import mongoose from "mongoose";
import Stock from "./stock.model.js";
import StockLedger from "./stockLedger.model.js";
import ApiError from "../../utils/ApiError.js";
import { queueNotificationSync } from "../../socket/notificationSyncQueue.js";

/*
  moveStock — called by:
    - Purchase Invoice     → purchase_in
    - Purchase Return      → purchase_return
    - Sales Invoice        → sales_out
    - Sales Return         → sales_return
    - Stock Transfer       → transfer_out + transfer_in (two calls)
    - Stock Adjustment     → adjustment_in or adjustment_out
    - Opening Stock        → opening_stock
*/

export const moveStock = async (
  {
    companyId,
    branchId,
    financialYearId,
    warehouseId,
    itemId,
    movementType,
    qty,
    rate = 0,
    referenceType,
    referenceId,
    referenceNo,
    linkedWarehouseId = null,
    notes = "",
  },
  session = null
) => {
  // ── Determine direction ─────────────────────────────────────
  const inMovements = [
    "purchase_in",
    "sales_return",
    "transfer_in",
    "adjustment_in",
    "opening_stock",
  ];
  const outMovements = [
    "sales_out",
    "purchase_return",
    "transfer_out",
    "adjustment_out",
  ];

  const isIn = inMovements.includes(movementType);
  const isOut = outMovements.includes(movementType);

  if (!isIn && !isOut) {
    throw new ApiError(400, `Invalid movement type: ${movementType}`);
  }

  // ── Get or create stock record ──────────────────────────────
  let stock = await Stock.findOne({
    companyId,
    warehouseId,
    itemId,
    financialYearId,
  }).session(session);

  if (!stock) {
    // First time this item appears in this warehouse+FY
    stock = new Stock({
      companyId,
      branchId,
      financialYearId,
      warehouseId,
      itemId,
      qty: 0,
      avgCost: 0,
    });
  }

  // ── Check sufficient stock for out movements ────────────────
  if (isOut && stock.qty < qty) {
    throw new ApiError(
      400,
      `Insufficient stock. Available: ${stock.qty}, Requested: ${qty}`
    );
  }

  // ── Calculate new qty ───────────────────────────────────────
  const prevQty = stock.qty;
  const newQty = isIn ? prevQty + qty : prevQty - qty;
  const value = qty * rate;

  // ── Weighted average cost — only on IN movements ────────────
  // Formula: (prevQty * prevAvgCost + newQty * newRate) / totalQty
  if (isIn && rate > 0) {
    const prevValue = prevQty * stock.avgCost;
    const newValue = qty * rate;
    stock.avgCost = (prevValue + newValue) / newQty;
  }

  stock.qty = newQty;

  // ── Save stock ──────────────────────────────────────────────
  if (session) {
    await stock.save({ session });
  } else {
    await stock.save();
  }

  // ── Create ledger entry ─────────────────────────────────────
  const ledgerData = {
    companyId,
    branchId,
    financialYearId,
    warehouseId,
    itemId,
    movementType,
    qty,
    rate,
    value,
    balanceQty: newQty,
    referenceType,
    referenceId,
    referenceNo,
    linkedWarehouseId,
    notes,
  };

  if (session) {
    await StockLedger.create([ledgerData], { session });
  } else {
    await StockLedger.create(ledgerData);
  }

  queueNotificationSync(companyId, financialYearId);

  return stock;
};

// ── Get current stock for item in warehouse ─────────────────
export const getStock = async ({
  companyId,
  warehouseId,
  itemId,
  financialYearId,
}) => {
  return Stock.findOne({ companyId, warehouseId, itemId, financialYearId })
    .populate("itemId", "name code")
    .populate("warehouseId", "name code")
    .lean();
};

// ── Get all stock for a company ───────────────────────────
export const getCompanyStock = async ({ companyId, financialYearId }) => {
  return Stock.find({ companyId, financialYearId, qty: { $gt: 0 } })
    .populate("itemId", "name code uomId")
    .populate("warehouseId", "name code")
    .sort({ updatedAt: -1 })
    .lean();
};

// ── Get all stock for a warehouse ───────────────────────────
export const getWarehouseStock = async ({
  companyId,
  warehouseId,
  financialYearId,
}) => {
  return Stock.find({
    companyId,
    warehouseId,
    financialYearId,
    qty: { $gt: 0 },
  })
    .populate("itemId", "name code uomId")
    .populate("warehouseId", "name code")
    .sort({ updatedAt: -1 })
    .lean();
};

// ── Get stock ledger for item in warehouse ──────────────────
export const getStockLedger = async ({
  companyId,
  warehouseId,
  itemId,
  financialYearId,
  page = 1,
  limit = 50,
}) => {
  const filter = { companyId, warehouseId, financialYearId };
  if (itemId) filter.itemId = itemId;

  const skip = (page - 1) * limit;

  const [data, total] = await Promise.all([
    StockLedger.find(filter)
      .populate("itemId", "name code")
      .populate("warehouseId", "name code")
      .populate("linkedWarehouseId", "name code")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    StockLedger.countDocuments(filter),
  ]);

  return { data, total, page, totalPages: Math.ceil(total / limit) };
};
// ── Reversal helpers for approved "delete last document" flows ─────────────

/**
 * Weighted-average cost before an IN movement, derived from the cost after it.
 * Only valid when no other cost-changing IN happened since (caller checks).
 * Returns null when it cannot be derived (previous qty 0 → avg is irrelevant).
 */
export const computeAvgCostBeforeIn = ({ avgAfter, qtyBefore, qtyIn, rate }) => {
  if (!(qtyBefore > 0) || !(rate > 0)) return null;
  const before = (avgAfter * (qtyBefore + qtyIn) - qtyIn * rate) / qtyBefore;
  return Number.isFinite(before) && before >= 0 ? before : null;
};

const COST_IN_TYPES = ["purchase_in", "sales_return", "transfer_in", "opening_stock"];

/** Throws unless every (warehouse,item) has enough stock to take `rows` out. */
export const assertStockAvailable = async ({ companyId, financialYearId, rows }) => {
  const need = new Map();
  for (const r of rows) {
    const key = `${r.warehouseId}|${r.itemId}`;
    need.set(key, (need.get(key) ?? 0) + Number(r.qty));
  }
  for (const [key, qty] of need) {
    const [warehouseId, itemId] = key.split("|");
    const stock = await Stock.findOne({ companyId, financialYearId, warehouseId, itemId });
    if ((stock?.qty ?? 0) + 1e-9 < qty) {
      throw new ApiError(
        400,
        `Cannot delete: stock already used (available ${stock?.qty ?? 0}, needs ${qty} to reverse). ` +
          "Reverse the later sales/returns first."
      );
    }
  }
};

const ledgerRowsFor = (companyId, financialYearId, referenceType, referenceId, types, session) =>
  StockLedger.find({
    companyId, financialYearId, referenceType, referenceId, movementType: { $in: types },
  })
    .sort({ _id: -1 })
    .session(session ?? null);

/** Undo IN movements (purchase_in / sales_return) with adjustment_out; restores avg cost when derivable. */
export const reverseInMovements = async (
  { companyId, branchId, financialYearId, referenceType, referenceId, referenceNo, notes },
  session = null
) => {
  const rows = await ledgerRowsFor(
    companyId, financialYearId, referenceType, referenceId,
    ["purchase_in", "sales_return"], session
  );
  await assertStockAvailable({
    companyId, financialYearId,
    rows: rows.map((r) => ({ warehouseId: r.warehouseId, itemId: r.itemId, qty: r.qty })),
  });

  for (const row of rows) {
    const laterCostIn = await StockLedger.exists({
      companyId, financialYearId,
      warehouseId: row.warehouseId, itemId: row.itemId,
      movementType: { $in: COST_IN_TYPES }, rate: { $gt: 0 },
      _id: { $gt: row._id },
    }).session(session ?? null);

    const before = laterCostIn
      ? null
      : await (async () => {
          const st = await Stock.findOne({
            companyId, financialYearId, warehouseId: row.warehouseId, itemId: row.itemId,
          }).session(session ?? null);
          return computeAvgCostBeforeIn({
            avgAfter: st?.avgCost ?? 0,
            qtyBefore: row.balanceQty - row.qty,
            qtyIn: row.qty,
            rate: row.rate,
          });
        })();

    await moveStock({
      companyId, branchId, financialYearId,
      warehouseId: row.warehouseId, itemId: row.itemId,
      movementType: "adjustment_out", qty: row.qty, rate: 0,
      referenceType, referenceId, referenceNo, notes,
    }, session);

    if (before !== null) {
      const st = await Stock.findOne({
        companyId, financialYearId, warehouseId: row.warehouseId, itemId: row.itemId,
      }).session(session ?? null);
      st.avgCost = Number(before.toFixed(4));
      await st.save(session ? { session } : undefined);
    }
  }
};

/** Undo OUT movements (sales_out / purchase_return) with adjustment_in at rate 0 (avg cost untouched). */
export const reverseOutMovements = async (
  { companyId, branchId, financialYearId, referenceType, referenceId, referenceNo, notes },
  session = null
) => {
  const rows = await ledgerRowsFor(
    companyId, financialYearId, referenceType, referenceId,
    ["sales_out", "purchase_return"], session
  );
  for (const row of rows) {
    await moveStock({
      companyId, branchId, financialYearId,
      warehouseId: row.warehouseId, itemId: row.itemId,
      movementType: "adjustment_in", qty: row.qty, rate: 0,
      referenceType, referenceId, referenceNo, notes,
    }, session);
  }
};
