import SalesInvoice  from "./salesInvoice.model.js";
import Customer      from "../../masters/customer/customer.model.js";
import { salesCustomerTypeFilter } from "../../masters/customer/customer.service.js";
import Item          from "../../masters/item/item.model.js";
import PriceLevel    from "../../masters/priceLevel/priceLevel.model.js";
import Stock         from "../../stock/stock.model.js";
import { moveStock } from "../../stock/stock.services.js";
import ApiError      from "../../../utils/ApiError.js";
import { withTransaction, sessionOpts } from "../../../utils/withTransaction.js";
import { postSalesInvoice, reverseDocumentJournal } from "../../accounting/journal/posting.service.js";
import Allocation from "../../receipt-payment/allocation.model.js";
import SalesReturn from "../salesReturn/salesReturn.model.js";
import DeletedDocument from "../../audit/deletedDocument.model.js";
import { assertLatestDocument } from "../../../utils/documentDeletion.js";
import { getNextSalesInvoiceNo } from "../../documentNumber/documentNumber.service.js";
import { regexContains } from "../../../utils/escapeRegex.js";
import { optionalObjectId, optionalSearchString } from "../../../utils/sanitizeInput.js";
import { transactionListSort } from "../../../utils/documentSort.js";
import { aggregateDocumentListSummary } from "../../../utils/listSummary.js";
import {
  persistUnlinkedManualReturnsForCustomer,
  persistUnlinkedManualReturnsForInvoice,
} from "../salesReturn/salesReturnCredits.js";
import {
  getDocumentDiscountAmount,
  sumDocumentItemQty,
} from "../../../utils/discountTotals.js";
import {
  computeInvoiceBalance,
  computePaymentStatus,
} from "../../../utils/invoicePaymentStatus.js";
import Branch from "../../branch/branch.model.js";
import {
  calculateLineGst,
  resolveGstSupplyType,
  resolvePartyStateCode,
} from "../../../utils/gstTax.js";

const customerSnapshotFromCustomer = (customer) => ({
  name: customer.name,
  gstin: customer.gstin || "",
  place: customer.address?.place || "",
  state: customer.address?.state || "",
  stateCode: resolvePartyStateCode({
    gstin: customer.gstin,
    address: customer.address,
  }),
  address: [customer.address?.line1, customer.address?.place, customer.address?.city]
    .filter(Boolean)
    .join(", "),
});

const resolveCustomerSnapshot = (invoice) => {
  if (invoice.customerSnapshot?.name) return invoice.customerSnapshot;
  const customer =
    invoice.customerId && typeof invoice.customerId === "object" ? invoice.customerId : null;
  return customer ? customerSnapshotFromCustomer(customer) : invoice.customerSnapshot ?? {};
};

const round2 = (n) => Number(Number(n).toFixed(2));

const computeInvoiceTotals = ({
  lineNetAmount,
  totalSGST,
  totalCGST,
  totalIGST = 0,
  cashDiscountPercent = 0,
  cashDiscountAmt: cashDiscountInput = 0,
}) => {
  const netAmount = round2(lineNetAmount);
  const totalTax = round2(totalSGST + totalCGST + totalIGST);
  const total = round2(netAmount + totalTax);
  const billTotal = Math.round(total);
  const roundOff = round2(billTotal - total);

  const cashDiscPct = Number(cashDiscountPercent) || 0;
  const manualCashDisc = round2(cashDiscountInput);
  let cashDiscountAmt =
    manualCashDisc > 0
      ? manualCashDisc
      : round2(billTotal * cashDiscPct / 100);

  if (cashDiscountAmt > billTotal) {
    cashDiscountAmt = billTotal;
  }

  const grandTotal = round2(billTotal - cashDiscountAmt);

  return {
    lineNetAmount: netAmount,
    netAmount,
    totalSGST: round2(totalSGST),
    totalCGST: round2(totalCGST),
    totalTax,
    total,
    roundOff,
    billTotal,
    cashDiscountPercent: cashDiscPct,
    cashDiscountAmt,
    grandTotal,
  };
};

// ── Create Sales Invoice ──────────────────────────────────────
export const createSalesInvoice = async ({
  companyId,
  branchId,
  financialYearId,
  warehouseId,
  invoiceDate,
  salesType,
  priceLevelId,
  customerId,
  items,
  notes,
  cashDiscountPercent = 0,
  cashDiscountAmt = 0,
  userId,
}) => {
  const customer = await Customer.findOne({
    _id: customerId,
    companyId,
    type: "sales",
    isActive: true,
    ...salesCustomerTypeFilter(salesType),
  });
  if (!customer) {
    throw new ApiError(404, `Customer not found. Must be a ${salesType} customer.`);
  }

  const priceLevel = await PriceLevel.findOne({
    _id: priceLevelId,
    companyId,
    isActive: true,
  });
  if (!priceLevel) throw new ApiError(404, "Price level not found");

  const branch = await Branch.findOne({ _id: branchId, companyId }).select("address gstin");
  const supplierStateCode = resolvePartyStateCode({
    gstin: branch?.gstin,
    address: branch?.address,
  });
  const placeOfSupplyStateCode = resolvePartyStateCode({
    gstin: customer.gstin,
    address: customer.address,
  });
  const gstSupplyType = resolveGstSupplyType(
    supplierStateCode,
    placeOfSupplyStateCode
  );

  const itemIds = items.map((i) => i.itemId);
  const dbItems = await Item.find({
    _id: { $in: itemIds },
    companyId,
    isActive: true,
  }).populate("uomId", "name shortCode");
  if (dbItems.length !== itemIds.length) {
    throw new ApiError(400, "One or more items not found");
  }

  const invoiceNo = await getNextSalesInvoiceNo(companyId, financialYearId, salesType);

  let lineNetAmount = 0;
  let totalSGST = 0;
  let totalCGST = 0;
  let totalIGST = 0;

  const processedItems = items.map((row, index) => {
    const dbItem = dbItems.find((d) => String(d._id) === String(row.itemId));

    const priceLevelPct = priceLevel.taxPercent;
    const baseRate = Number(dbItem.price) || Number(row.baseRate) || 0;
    const rate = Number((baseRate + (baseRate * priceLevelPct / 100)).toFixed(2));
    const taxPercent = Number(dbItem.taxPercent) || 18;

    const discount = Number(row.discount) || 0;
    const grossAmt = Number((rate * row.qty).toFixed(2));
    const discountAmt = Number((grossAmt * discount / 100).toFixed(2));
    const taxableValue = Number((grossAmt - discountAmt).toFixed(2));

    const gst = calculateLineGst({
      taxableValue,
      taxPercent,
      supplierStateCode,
      placeOfSupplyStateCode,
    });
    const total = Number((taxableValue + gst.sgst + gst.cgst + gst.igst).toFixed(2));

    lineNetAmount += taxableValue;
    totalSGST += gst.sgst;
    totalCGST += gst.cgst;
    totalIGST += gst.igst;

    return {
      slNo: index + 1,
      itemId: row.itemId,
      hsn: row.hsn || dbItem.hsnCode || dbItem.hsn || "",
      uomId: dbItem.uomId._id,
      baseRate,
      priceLevelPct,
      rate,
      qty: row.qty,
      discount,
      discountAmt,
      taxableValue,
      taxPercent,
      sgst: gst.sgst,
      cgst: gst.cgst,
      igst: gst.igst,
      total,
    };
  });

  const totals = computeInvoiceTotals({
    lineNetAmount,
    totalSGST,
    totalCGST,
    totalIGST,
    cashDiscountPercent,
    cashDiscountAmt,
  });

  if (totals.grandTotal <= 0 && totals.lineNetAmount <= 0) {
    throw new ApiError(
      400,
      "Invoice total is zero. Check item sales rate / price in product master."
    );
  }

  const paidAmount = 0;
  const balanceAmount = round2(totals.grandTotal);
  const paymentStatus = "pending";

  const customerSnapshot = customerSnapshotFromCustomer(customer);

  const priceLevelSnapshot = {
    name: priceLevel.name,
    taxPercent: priceLevel.taxPercent,
  };

  return withTransaction(async (session) => {
    const [invoice] = await SalesInvoice.create(
      [{
        companyId,
        branchId,
        financialYearId,
        warehouseId,
        invoiceNo,
        invoiceDate: new Date(invoiceDate),
        salesType,
        priceLevelId,
        priceLevelSnapshot,
        customerId,
        customerSnapshot,
        supplierStateCode,
        placeOfSupplyStateCode,
        gstSupplyType,
        items: processedItems,
        lineNetAmount: totals.lineNetAmount,
        cashDiscountPercent: totals.cashDiscountPercent,
        cashDiscountAmt: totals.cashDiscountAmt,
        billTotal: totals.billTotal,
        netAmount: totals.netAmount,
        totalSGST: totals.totalSGST,
        totalCGST: totals.totalCGST,
        totalIGST,
        totalTax: totals.totalTax,
        total: totals.total,
        roundOff: totals.roundOff,
        grandTotal: totals.grandTotal,
        paidAmount,
        balanceAmount,
        paymentStatus,
        status: "confirmed",
        notes,
      }],
      sessionOpts(session)
    );

    for (const row of processedItems) {
      const stock = await Stock.findOne({
        companyId,
        warehouseId,
        itemId: row.itemId,
        financialYearId,
      }).session(session);
      row.avgCost = stock?.avgCost ?? 0;

      await moveStock({
        companyId,
        branchId,
        financialYearId,
        warehouseId,
        itemId: row.itemId,
        uomId: row.uomId,
        movementType: "sales_out",
        qty: row.qty,
        rate: row.rate,
        referenceType: "SalesInvoice",
        referenceId: invoice._id,
        referenceNo: invoiceNo,
      }, session);
    }

    await postSalesInvoice(
      {
        companyId,
        branchId,
        financialYearId,
        warehouseId,
        invoice,
        items: processedItems,
        userId,
      },
      session
    );

    return invoice;
  });
};

// ── Get all sales invoices ────────────────────────────────────
export const getAllSalesInvoices = async ({
  companyId, branchId, financialYearId,
  page = 1, limit = 20, search = "", salesType, customerId,
  warehouseId, dateFrom, dateTo, status,
}) => {
  const filter = { companyId, branchId, financialYearId, isActive: true };
  const safeSearch = optionalSearchString(search);
  if (safeSearch) {
    const pattern = regexContains(safeSearch);
    filter.$or = [{ invoiceNo: pattern }, { "customerSnapshot.name": pattern }];
  }
  if (salesType) filter.salesType = salesType;
  const safeCustomerId = optionalObjectId(customerId, "customer id");
  if (safeCustomerId) filter.customerId = safeCustomerId;
  const safeWarehouseId = optionalObjectId(warehouseId, "warehouse id");
  if (safeWarehouseId) filter.warehouseId = safeWarehouseId;
  if (status) filter.status = status;
  if (dateFrom || dateTo) {
    filter.invoiceDate = {};
    if (dateFrom) filter.invoiceDate.$gte = new Date(dateFrom);
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      filter.invoiceDate.$lte = end;
    }
  }

  const skip = (page - 1) * limit;
  const [data, total, summary] = await Promise.all([
    SalesInvoice.find(filter)
      .populate("customerId",   "name phone")
      .populate("warehouseId",  "name code")
      .populate("priceLevelId", "name taxPercent")
      .select("invoiceNo invoiceDate salesType customerId customerSnapshot warehouseId priceLevelSnapshot netAmount grandTotal returnedAmount paidAmount balanceAmount paymentStatus saleMode status createdAt cashDiscountAmt totalSGST totalCGST roundOff items.qty items.discountAmt")
      .sort(transactionListSort)
      .skip(skip).limit(limit).lean(),
    SalesInvoice.countDocuments(filter),
    aggregateDocumentListSummary(SalesInvoice, filter),
  ]);

  const enriched = data.map(({ items, ...inv }) => {
    const row = {
      ...inv,
      customerSnapshot: resolveCustomerSnapshot(inv),
      discountAmount: getDocumentDiscountAmount({ items, ...inv }),
      totalQty: sumDocumentItemQty(items),
    };
    return {
      ...row,
      balanceAmount: computeInvoiceBalance(row),
      paymentStatus: computePaymentStatus(row),
    };
  });

  return {
    data: enriched,
    total,
    page:       Number(page),
    totalPages: Math.ceil(total / limit),
    hasNext:    page < Math.ceil(total / limit),
    summary,
  };
};

// ── Get one sales invoice ─────────────────────────────────────
export const getOneSalesInvoice = async (companyId, invoiceId) => {
  const meta = await SalesInvoice.findOne({ _id: invoiceId, companyId })
    .select("companyId financialYearId customerId")
    .lean();
  if (!meta) throw new ApiError(404, "Sales invoice not found");

  const customerId =
    typeof meta.customerId === "object" ? meta.customerId._id : meta.customerId;
  await persistUnlinkedManualReturnsForCustomer(
    meta.companyId,
    meta.financialYearId,
    customerId
  );
  await persistUnlinkedManualReturnsForInvoice(
    meta.companyId,
    meta.financialYearId,
    invoiceId
  );

  const invoice = await SalesInvoice.findOne({ _id: invoiceId, companyId })
    .populate("customerId",    "name phone gstin address")
    .populate("warehouseId",   "name code")
    .populate("priceLevelId",  "name taxPercent")
    .populate("items.itemId",  "name code hsn")
    .populate("items.uomId",   "name shortCode")
    .lean();
  if (!invoice) throw new ApiError(404, "Sales invoice not found");
  const row = {
    ...invoice,
    customerSnapshot: resolveCustomerSnapshot(invoice),
  };
  return {
    ...row,
    balanceAmount: computeInvoiceBalance(row),
    paymentStatus: computePaymentStatus(row),
  };
};

// ── Delete a sales invoice (admin / super admin only; route-guarded) ──
/**
 * Hard-deletes the invoice so its number is free again, but only after:
 *  - blocking if payments or returns exist against it,
 *  - reversing stock (adjustment_in ledger rows) and the journal (reversal entry),
 *  - saving a full snapshot in DeletedDocument for audit.
 * Only the LAST invoice of its series (company/FY/salesType) can be deleted, so the next
 * number (derived from the latest remaining invoice) reuses the freed number — no gaps.
 */
export const deleteSalesInvoice = async ({
  companyId, branchId, financialYearId, invoiceId, userId, userRole, reason,
}) => {
  return withTransaction(async (session) => {
    const invoice = await SalesInvoice.findOne({
      _id: invoiceId, companyId, branchId, financialYearId,
    }).session(session);
    if (!invoice) throw new ApiError(404, "Sales invoice not found");

    await assertLatestDocument({
      Model: SalesInvoice,
      numberField: "invoiceNo",
      doc: invoice,
      scope: { companyId, financialYearId, salesType: invoice.salesType },
      label: `${invoice.salesType} sales invoice`,
      session,
    });

    if (Number(invoice.paidAmount || 0) > 0 || Number(invoice.returnedAmount || 0) > 0) {
      throw new ApiError(400, "Cannot delete: payments or returns are recorded against this invoice. Reverse them first.");
    }
    const [allocation, salesReturn] = await Promise.all([
      Allocation.findOne({ companyId, invoiceId: invoice._id }).session(session),
      SalesReturn.findOne({ companyId, salesInvoiceId: invoice._id, isActive: { $ne: false } }).session(session),
    ]);
    if (allocation) {
      throw new ApiError(400, "Cannot delete: a receipt is allocated to this invoice. Remove the receipt first.");
    }
    if (salesReturn) {
      throw new ApiError(400, "Cannot delete: a sales return exists for this invoice.");
    }

    // Stock back in (rate 0 keeps avgCost untouched — sales_out never changed it)
    for (const row of invoice.items) {
      await moveStock({
        companyId,
        branchId,
        financialYearId,
        warehouseId: invoice.warehouseId,
        itemId: row.itemId,
        movementType: "adjustment_in",
        qty: row.qty,
        rate: 0,
        referenceType: "SalesInvoice",
        referenceId: invoice._id,
        referenceNo: invoice.invoiceNo,
        notes: `Deleted sales invoice ${invoice.invoiceNo}`,
      }, session);
    }

    await reverseDocumentJournal({
      companyId, branchId, financialYearId,
      referenceType: "SalesInvoice",
      referenceId: invoice._id,
      entryDate: new Date(),
      userId,
    }, session);

    await DeletedDocument.create([{
      companyId, branchId, financialYearId,
      documentType: "SalesInvoice",
      documentId: invoice._id,
      documentNo: invoice.invoiceNo,
      snapshot: invoice.toObject(),
      deletedBy: userId,
      deletedByRole: userRole,
      reason: typeof reason === "string" ? reason.slice(0, 500) : undefined,
    }], sessionOpts(session));

    await SalesInvoice.deleteOne({ _id: invoice._id }, sessionOpts(session));

    return { _id: invoice._id, invoiceNo: invoice.invoiceNo };
  });
};
