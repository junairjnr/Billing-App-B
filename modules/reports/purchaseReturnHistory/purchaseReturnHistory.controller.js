import ApiResponse from "../../../utils/ApiResponse.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import PurchaseReturn from "../../purchase/purchaseReturn/purchaseReturn.model.js";
import {
  compareByDateThenCreated,
  purchaseReturnReportSort,
} from "../../../utils/documentSort.js";
import { reportSearchMatcher } from "../reportSearch.js";
import { optionalObjectId } from "../../../utils/sanitizeInput.js";

const DEFAULT_GST_PERCENT = 18;

const lineTax = (itemRow) => {
  const taxableValue = Number(
    itemRow?.taxableValue ?? Number(itemRow?.qty || 0) * Number(itemRow?.rate || 0)
  );
  const taxPercent = Number(itemRow?.taxPercent) || DEFAULT_GST_PERCENT;
  const sgst =
    itemRow?.sgst > 0
      ? Number(itemRow.sgst)
      : Number(((taxableValue * taxPercent) / 200).toFixed(2));
  const cgst =
    itemRow?.cgst > 0
      ? Number(itemRow.cgst)
      : Number(((taxableValue * taxPercent) / 200).toFixed(2));
  return { taxableValue, sgst, cgst };
};

export const purchaseReturnHistory = asyncHandler(async (req, res) => {
  const { dateFrom, dateTo, search, page = 1, limit = 20 } = req.query;
  const itemId = optionalObjectId(req.query.itemId, "itemId");
  const vendorId = optionalObjectId(req.query.vendorId, "vendorId");

  const matchesSearch = reportSearchMatcher(search);

  const filter = {
    companyId: req.companyId,
    branchId: req.branchId,
    financialYearId: req.fyId,
    isActive: { $ne: false },
    status: "confirmed",
  };

  if (itemId) filter["items.itemId"] = itemId;
  if (vendorId) filter.vendorId = vendorId;
  if (dateFrom || dateTo) {
    filter.returnDate = {};
    if (dateFrom) filter.returnDate.$gte = new Date(dateFrom);
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      filter.returnDate.$lte = end;
    }
  }

  const skip = (Number(page) - 1) * Number(limit);

  const returns = await PurchaseReturn.find(filter)
    .populate("vendorId", "name phone")
    .populate("warehouseId", "name code")
    .populate("items.itemId", "name code hsnCode")
    .select(
      "returnNo returnDate vendorId vendorSnapshot warehouseId originalInvoiceNo vendorInvoiceNo items roundOff grandTotal status createdAt"
    )
    .sort(purchaseReturnReportSort)
    .lean();

  // Round-off is document-level: carried once, on the first line shown for each document.
  const roundOffSeen = new Set();
  const mapRow = (doc, itemRow) => {
    const docKey = String(doc._id);
    const roundOff = roundOffSeen.has(docKey) ? 0 : Number(doc.roundOff || 0);
    roundOffSeen.add(docKey);
    const { taxableValue, sgst, cgst } = lineTax(itemRow);
    const total =
      itemRow?.total > 0 ? itemRow.total : Number((taxableValue + sgst + cgst).toFixed(2));

    return {
      _id: doc._id,
      roundOff,
      returnNo: doc.returnNo,
      returnId: doc._id,
      returnDate: doc.returnDate,
      createdAt: doc.createdAt,
      originalInvoiceNo: doc.originalInvoiceNo,
      vendorInvoiceNo: doc.vendorInvoiceNo,
      vendor: typeof doc.vendorId === "object" ? doc.vendorId : doc.vendorSnapshot,
      warehouse: doc.warehouseId,
      itemId: itemRow?.itemId?._id ?? itemRow?.itemId,
      itemName: typeof itemRow?.itemId === "object" ? itemRow.itemId.name : "",
      hsn:
        itemRow?.hsn ||
        (typeof itemRow?.itemId === "object" ? itemRow.itemId.hsnCode : "") ||
        "",
      discount: Number(itemRow?.discount) || 0,
      discountAmt: Number(itemRow?.discountAmt) || 0,
      qty: itemRow?.qty || 0,
      rate: itemRow?.rate || 0,
      taxableValue,
      sgst,
      cgst,
      total,
    };
  };

  const allRows = returns
    .flatMap((doc) => {
      const itemRows = itemId
        ? doc.items.filter(
            (row) =>
              row.itemId?._id?.toString() === itemId || row.itemId?.toString() === itemId
          )
        : doc.items;
      return itemRows.map((itemRow) => mapRow(doc, itemRow));
    })
    .filter((row) =>
      matchesSearch(row.returnNo, row.originalInvoiceNo, row.vendor?.name, row.itemName)
    );

  allRows.sort(compareByDateThenCreated("returnDate"));

  const total = allRows.length;
  const rows = allRows.slice(skip, skip + Number(limit));

  const summary = {
    totalReturns: new Set(allRows.map((row) => String(row.returnId))).size,
    totalQty: Number(allRows.reduce((sum, row) => sum + row.qty, 0).toFixed(2)),
    totalValue: Number(allRows.reduce((sum, row) => sum + row.total, 0).toFixed(2)),
    totalTaxable: Number(allRows.reduce((sum, row) => sum + row.taxableValue, 0).toFixed(2)),
    totalSGST: Number(allRows.reduce((sum, row) => sum + row.sgst, 0).toFixed(2)),
    totalCGST: Number(allRows.reduce((sum, row) => sum + row.cgst, 0).toFixed(2)),
    totalTax: Number(
      allRows.reduce((sum, row) => sum + row.sgst + row.cgst + (row.igst ?? 0), 0).toFixed(2)
    ),
    totalDiscount: Number(
      allRows.reduce((sum, row) => sum + row.discountAmt, 0).toFixed(2)
    ),
    avgRate: allRows.length
      ? Number((allRows.reduce((sum, row) => sum + row.rate, 0) / allRows.length).toFixed(2))
      : 0,
  };

  res.json(
    new ApiResponse(200, {
      rows,
      total,
      page: Number(page),
      totalPages: Math.ceil(total / Number(limit)) || 1,
      hasNext: Number(page) < Math.ceil(total / Number(limit)),
      summary,
    })
  );
});
