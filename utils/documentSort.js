/**
 * Transaction lists (sales, purchase, returns, receipts, payments).
 * Last saved record first. `_id` keeps that order when two saves share a timestamp.
 */
export const transactionListSort = { createdAt: -1, _id: -1 };

/** Reports / exports — newest document date, then last save, then later id. */
export const salesInvoiceReportSort = { invoiceDate: -1, createdAt: -1, _id: -1 };
export const salesReturnReportSort = { returnDate: -1, createdAt: -1, _id: -1 };
export const purchaseInvoiceReportSort = { purchaseDate: -1, createdAt: -1, _id: -1 };
export const purchaseReturnReportSort = { returnDate: -1, createdAt: -1, _id: -1 };

const timeValue = (value) => {
  const ms = new Date(value || 0).getTime();
  return Number.isFinite(ms) ? ms : 0;
};

const idKey = (doc) => {
  const id = doc?._id;
  if (!id) return "";
  if (typeof id === "string") return id;
  if (typeof id.toHexString === "function") return id.toHexString();
  return String(id);
};

/** Later insert first when every other key matches. Equal ids stay put. */
export const compareIdDesc = (a, b) => {
  const aId = idKey(a);
  const bId = idKey(b);
  if (aId === bId) return 0;
  return aId < bId ? 1 : -1;
};

export const compareByDateThenCreated = (dateField) => (a, b) => {
  const dateDiff = timeValue(b[dateField]) - timeValue(a[dateField]);
  if (dateDiff !== 0) return dateDiff;
  const createdDiff = timeValue(b.createdAt) - timeValue(a.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return compareIdDesc(a, b);
};
