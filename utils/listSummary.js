/** Full-filter totals for paginated document lists (not page-only). */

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
    { $match: filter },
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
    { $match: filter },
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
