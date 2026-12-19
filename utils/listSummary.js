/** Full-filter totals for paginated document lists (not page-only). */
import mongoose from "mongoose";

const OBJECT_ID_HEX = /^[a-f\d]{24}$/i;

/**
 * Mongoose casts find()/countDocuments() filters but NOT aggregate $match.
 * Tenant ids arrive as strings (req.companyId etc.), so without this the
 * aggregate matched nothing and list totals came back as 0.
 * Casts 24-hex strings on `_id` / `*Id` keys (also inside $in/$or/$and).
 */
export const castFilterIdsForAggregate = (value, key = "") => {
  if (Array.isArray(value)) {
    return value.map((v) => castFilterIdsForAggregate(v, key));
  }
  if (typeof value === "string") {
    return (key === "_id" || /Id$/.test(key)) && OBJECT_ID_HEX.test(value)
      ? new mongoose.Types.ObjectId(value)
      : value;
  }
  if (
    value &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        // operator keys ($in, $ne…) keep the parent field name; $or/$and arrays reset it
        castFilterIdsForAggregate(v, k.startsWith("$") && k !== "$or" && k !== "$and" ? key : k),
      ])
    );
  }
  return value;
};

const money = (n) => Number((Number(n) || 0).toFixed(2));
const qty = (n) => Number((Number(n) || 0).toFixed(3));

const emptyDocumentSummary = () => ({
  count: 0,
  totalQty: 0,
  discountAmount: 0,
  netAmount: 0,
  totalSGST: 0,
  totalCGST: 0,
  totalTax: 0,
  grandTotal: 0,
});

/**
 * Aggregate invoice/return list metrics matching the same filter as the page query.
 * Uses stored totals; qty/discount from line items when present.
 */
export const aggregateDocumentListSummary = async (Model, filter) => {
  const [row] = await Model.aggregate([
    { $match: castFilterIdsForAggregate(filter) },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        grandTotal: { $sum: { $ifNull: ["$grandTotal", 0] } },
        netAmount: { $sum: { $ifNull: ["$netAmount", 0] } },
        totalSGST: { $sum: { $ifNull: ["$totalSGST", 0] } },
        totalCGST: { $sum: { $ifNull: ["$totalCGST", 0] } },
        cashDiscountAmt: { $sum: { $ifNull: ["$cashDiscountAmt", 0] } },
        lineDiscountAmt: {
          $sum: {
            $sum: {
              $map: {
                input: { $ifNull: ["$items", []] },
                as: "line",
                in: { $ifNull: ["$$line.discountAmt", 0] },
              },
            },
          },
        },
        totalQty: {
          $sum: {
            $sum: {
              $map: {
                input: { $ifNull: ["$items", []] },
                as: "line",
                in: { $ifNull: ["$$line.qty", 0] },
              },
            },
          },
        },
      },
    },
  ]);

  if (!row) return emptyDocumentSummary();

  const totalSGST = money(row.totalSGST);
  const totalCGST = money(row.totalCGST);
  return {
    count: row.count ?? 0,
    totalQty: qty(row.totalQty),
    discountAmount: money(
      Number(row.cashDiscountAmt || 0) + Number(row.lineDiscountAmt || 0)
    ),
    netAmount: money(row.netAmount),
    totalSGST,
    totalCGST,
    totalTax: money(totalSGST + totalCGST),
    grandTotal: money(row.grandTotal),
  };
};

export const aggregateExpenseListSummary = async (Model, filter) => {
  const [row] = await Model.aggregate([
    { $match: castFilterIdsForAggregate(filter) },
    {
      $group: {
        _id: null,
        count: { $sum: 1 },
        totalAmount: { $sum: { $ifNull: ["$amount", 0] } },
      },
    },
  ]);

  return {
    count: row?.count ?? 0,
    totalAmount: money(row?.totalAmount),
  };
};
