import mongoose from "mongoose";
import PurchaseInvoice from "./purchaseInvoice.model.js";
import Customer        from "../../masters/customer/customer.model.js";
import Item            from "../../masters/item/item.model.js";
import { moveStock }   from "../../stock/stock.services.js";
import ApiError        from "../../../utils/ApiError.js";
import { withTransaction, sessionOpts } from "../../../utils/withTransaction.js";
import { postPurchaseInvoice, reverseDocumentJournal } from "../../accounting/journal/posting.service.js";
import Allocation from "../../receipt-payment/allocation.model.js";
import PurchaseReturn from "../purchaseReturn/purchaseReturn.model.js";
import { reverseInMovements } from "../../stock/stock.services.js";
import { assertLatestDocument, saveDeletedSnapshot } from "../../../utils/documentDeletion.js";
import {
  persistUnlinkedManualReturnsForVendor,
  persistUnlinkedManualReturnsForInvoice,
} from "../purchaseReturn/purchaseReturnCredits.js";
import { getNextPurchaseInvoiceNo } from "../../documentNumber/documentNumber.service.js";
import { regexContains } from "../../../utils/escapeRegex.js";
import { optionalObjectId, optionalSearchString } from "../../../utils/sanitizeInput.js";
import { normalizeAttachments } from "../../upload/upload.utils.js";
import { transactionListSort } from "../../../utils/documentSort.js";
import { aggregateDocumentListSummary } from "../../../utils/listSummary.js";
import {
  getDocumentDiscountAmount,
  sumDocumentItemQty,
} from "../../../utils/discountTotals.js";
import {
  computeInvoiceBalance,
  computePaymentStatus,
} from "../../../utils/invoicePaymentStatus.js";

const round2 = (n) => Number(Number(n).toFixed(2));

const computeInvoiceTotals = ({
  lineNetAmount,
  totalSGST,
  totalCGST,
  cashDiscountPercent = 0,
  cashDiscountAmt: cashDiscountInput = 0,
}) => {
  const netAmount = round2(lineNetAmount);
  const totalTax = round2(totalSGST + totalCGST);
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

// ── Create Purchase Invoice ───────────────────────────────────
export const createPurchaseInvoice = async ({
  companyId,
  branchId,
  financialYearId,
  warehouseId,
  vendorId,
  vendorInvoiceNo,
  purchaseDate,
  items,
  notes,
  attachments,
  cashDiscountPercent = 0,
  cashDiscountAmt = 0,
  userId,
}) => {
  return withTransaction(async (session) => {
    // 1. Validate vendor
    const vendor = await Customer.findOne({
      _id: vendorId, companyId, type: "purchase", isActive: true,
    }).session(session);
    if (!vendor) throw new ApiError(404, "Vendor not found or invalid");

    // 2. Validate items
    const itemIds = items.map((i) => i.itemId);
    const dbItems = await Item.find({
      _id: { $in: itemIds }, companyId, isActive: true,
    }).populate("uomId", "name shortCode").session(session);
    if (dbItems.length !== itemIds.length)
      throw new ApiError(400, "One or more items not found");

    // 3. Check for duplicate vendorInvoiceNo (within same company + vendor + financial year)
    if (vendorInvoiceNo && vendorInvoiceNo.trim() !== "") {
      const duplicate = await PurchaseInvoice.findOne({
        companyId,
        financialYearId,
        vendorId,
        vendorInvoiceNo: vendorInvoiceNo.trim(),
      }).session(session).lean();
      if (duplicate) {
        throw new ApiError(
          409,
          `Vendor invoice number "${vendorInvoiceNo.trim()}" already exists for this vendor in the current financial year (Ref: ${duplicate.invoiceNo})`
        );
      }
    }

    // 4. Generate invoice number
    const invoiceNo = await getNextPurchaseInvoiceNo(companyId, financialYearId);

    // 5. Calculate amounts
    let netAmount = 0, totalSGST = 0, totalCGST = 0;

    const processedItems = items.map((row, index) => {
      const dbItem      = dbItems.find((d) => String(d._id) === String(row.itemId));
      const discount     = Number(row.discount) || 0;
      const grossAmt     = Number((row.qty * row.rate).toFixed(2));
      const discountAmt  = Number((grossAmt * discount / 100).toFixed(2));
      const taxableValue = Number((grossAmt - discountAmt).toFixed(2));
      const taxPercent   = Number(row.taxPercent ?? dbItem.taxPercent ?? 18);
      const sgst         = Number((taxableValue * taxPercent / 200).toFixed(2));
      const cgst         = Number((taxableValue * taxPercent / 200).toFixed(2));
      const total        = Number((taxableValue + sgst + cgst).toFixed(2));

      netAmount  += taxableValue;
      totalSGST  += sgst;
      totalCGST  += cgst;

      return {
        slNo: index + 1,
        itemId: row.itemId,
        hsn:   row.hsn || dbItem.hsn || dbItem.hsnCode || "",
        uomId: dbItem.uomId._id,
        rate:  row.rate,
        qty:   row.qty,
        discount,
        discountAmt,
        taxableValue,
        taxPercent,
        sgst,
        cgst,
        total,
      };
    });

    const totals = computeInvoiceTotals({
      lineNetAmount: netAmount,
      totalSGST,
      totalCGST,
      cashDiscountPercent,
      cashDiscountAmt,
    });

    // 5. Vendor snapshot
    const vendorSnapshot = {
      name:      vendor.name,
      gstin:     vendor.gstin || "",
      place:     vendor.address?.place || "",
      state:     vendor.address?.state || "",
      stateCode: vendor.address?.stateCode || "",
      address:   [vendor.address?.line1, vendor.address?.place, vendor.address?.city]
                   .filter(Boolean).join(", "),
    };

    // 6. Create invoice
    const normalizedAttachments = normalizeAttachments(companyId, attachments);
    const [invoice] = await PurchaseInvoice.create([{
      companyId, branchId, financialYearId, warehouseId,
      invoiceNo, vendorInvoiceNo,
      purchaseDate: new Date(purchaseDate),
      vendorId, vendorSnapshot,
      items: processedItems,
      netAmount: totals.netAmount,
      totalSGST: totals.totalSGST,
      totalCGST: totals.totalCGST,
      totalTax: totals.totalTax,
      total: totals.total,
      roundOff: totals.roundOff,
      billTotal: totals.billTotal,
      cashDiscountPercent: totals.cashDiscountPercent,
      cashDiscountAmt: totals.cashDiscountAmt,
      grandTotal: totals.grandTotal,
      paidAmount: 0,
      balanceAmount: totals.grandTotal,
      paymentStatus: "pending",
      status: "confirmed", notes,
      attachments: normalizedAttachments,
    }], sessionOpts(session));

    for (const row of processedItems) {
      await moveStock({
        companyId, branchId, financialYearId, warehouseId,
        itemId:        row.itemId,
        uomId:         row.uomId,
        movementType:  "purchase_in",
        qty:           row.qty,
        rate:          row.rate,
        referenceType: "PurchaseInvoice",
        referenceId:   invoice._id,
        referenceNo:   invoiceNo,
      }, session);
    }

    await postPurchaseInvoice(
      { companyId, branchId, financialYearId, invoice, userId },
      session
    );

    return invoice;
  });
};

export const getAllPurchaseInvoices = async ({
  companyId,
  branchId,
  financialYearId,
  page = 1,
  limit = 20,
  search = "",
  warehouseId,
  vendorId,
  dateFrom,
  dateTo,
  status,
}) => {
  const filter = { companyId, branchId, financialYearId, isActive: true };
  const safeSearch = optionalSearchString(search);
  if (safeSearch) {
    const pattern = regexContains(safeSearch);
    filter.$or = [
      { invoiceNo: pattern },
      { vendorInvoiceNo: pattern },
      { "vendorSnapshot.name": pattern },
    ];
  }
  const safeWarehouseId = optionalObjectId(warehouseId, "warehouse id");
  if (safeWarehouseId) filter.warehouseId = safeWarehouseId;
  const safeVendorId = optionalObjectId(vendorId, "vendor id");
  if (safeVendorId) filter.vendorId = new mongoose.Types.ObjectId(safeVendorId);
  if (status) filter.status = status;
  if (dateFrom || dateTo) {
    filter.purchaseDate = {};
    if (dateFrom) filter.purchaseDate.$gte = new Date(dateFrom);
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      filter.purchaseDate.$lte = end;
    }
  }

  const skip = (page - 1) * limit;
  const [data, total, summary] = await Promise.all([
    PurchaseInvoice.find(filter)
      .populate("vendorId",    "name phone")
      .populate("warehouseId", "name code")
      .select(
        "invoiceNo vendorInvoiceNo purchaseDate vendorId vendorSnapshot warehouseId netAmount grandTotal returnedAmount paidAmount balanceAmount paymentStatus status createdAt cashDiscountAmt totalSGST totalCGST roundOff items.qty items.discountAmt"
      )
      .sort(transactionListSort)
      .skip(skip).limit(limit).lean(),
    PurchaseInvoice.countDocuments(filter),
    aggregateDocumentListSummary(PurchaseInvoice, filter),
  ]);

  const enriched = data.map(({ items, ...row }) => {
    const base = {
      ...row,
      discountAmount: getDocumentDiscountAmount({ items, ...row }),
      totalQty: sumDocumentItemQty(items),
    };
    return {
      ...base,
      balanceAmount: computeInvoiceBalance(base),
      paymentStatus: computePaymentStatus(base),
    };
  });

  return {
    data: enriched,
    total,
    page: Number(page),
    totalPages: Math.ceil(total / limit),
    summary,
    hasNext: page < Math.ceil(total / limit),
  };
};

export const getOnePurchaseInvoice = async (companyId, invoiceId) => {
  const meta = await PurchaseInvoice.findOne({ _id: invoiceId, companyId })
    .select("companyId financialYearId vendorId")
    .lean();
  if (!meta) throw new ApiError(404, "Purchase invoice not found");

  const vendorId =
    typeof meta.vendorId === "object" ? meta.vendorId._id : meta.vendorId;
  await persistUnlinkedManualReturnsForVendor(
    meta.companyId,
    meta.financialYearId,
    vendorId
  );
  await persistUnlinkedManualReturnsForInvoice(
    meta.companyId,
    meta.financialYearId,
    invoiceId
  );

  const invoice = await PurchaseInvoice.findOne({ _id: invoiceId, companyId })
    .populate("vendorId",     "name phone gstin address")
    .populate("warehouseId",  "name code")
    .populate("items.itemId", "name code hsn")
    .populate("items.uomId",  "name shortCode")
    .lean();
  if (!invoice) throw new ApiError(404, "Purchase invoice not found");
  return {
    ...invoice,
    balanceAmount: computeInvoiceBalance(invoice),
    paymentStatus: computePaymentStatus(invoice),
  };
};
// ── Delete the LAST purchase invoice (admin / super admin only; route-guarded) ──
/**
 * Removes the invoice completely so its number is reused by the next one:
 *  - latest invoice of the series only; blocked if paid / returned / allocated,
 *  - stock from the purchase is taken back out (blocked if it was already sold),
 *  - journal reversed (net zero on every account / vendor ledger),
 *  - snapshot kept in DeletedDocument, invoice hard-deleted.
 */
export const deletePurchaseInvoice = async ({
  companyId, branchId, financialYearId, invoiceId, userId, userRole, reason,
}) => {
  return withTransaction(async (session) => {
    const invoice = await PurchaseInvoice.findOne({
      _id: invoiceId, companyId, branchId, financialYearId,
    }).session(session);
    if (!invoice) throw new ApiError(404, "Purchase invoice not found");

    await assertLatestDocument({
      Model: PurchaseInvoice,
      numberField: "invoiceNo",
      doc: invoice,
      scope: { companyId, financialYearId },
      label: "purchase invoice",
      session,
    });

    if (Number(invoice.paidAmount || 0) > 0 || Number(invoice.returnedAmount || 0) > 0) {
      throw new ApiError(400, "Cannot delete: payments or returns are recorded against this invoice. Reverse them first.");
    }
    const [allocation, purchaseReturn] = await Promise.all([
      Allocation.findOne({ companyId, invoiceId: invoice._id }).session(session),
      PurchaseReturn.findOne({ companyId, purchaseInvoiceId: invoice._id, isActive: { $ne: false } }).session(session),
    ]);
    if (allocation) {
      throw new ApiError(400, "Cannot delete: a payment is allocated to this invoice. Remove the payment first.");
    }
    if (purchaseReturn) {
      throw new ApiError(400, "Cannot delete: a purchase return exists for this invoice.");
    }

    // Stock availability is verified for all lines before anything is changed.
    await reverseInMovements({
      companyId, branchId, financialYearId,
      referenceType: "PurchaseInvoice",
      referenceId: invoice._id,
      referenceNo: invoice.invoiceNo,
      notes: `Deleted purchase invoice ${invoice.invoiceNo}`,
    }, session);

    await reverseDocumentJournal({
      companyId, branchId, financialYearId,
      referenceType: "PurchaseInvoice",
      referenceId: invoice._id,
      entryDate: new Date(),
      userId,
    }, session);

    await saveDeletedSnapshot({
      companyId, branchId, financialYearId,
      documentType: "PurchaseInvoice", doc: invoice, documentNo: invoice.invoiceNo,
      userId, userRole, reason,
    }, session);

    await PurchaseInvoice.deleteOne({ _id: invoice._id }, sessionOpts(session));

    return { _id: invoice._id, invoiceNo: invoice.invoiceNo };
  });
};
