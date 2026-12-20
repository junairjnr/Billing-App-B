import test from "node:test";
import assert from "node:assert/strict";
import { documentNumberPrefix } from "../utils/documentDeletion.js";
import { computeAvgCostBeforeIn } from "../modules/stock/stock.services.js";

test("documentNumberPrefix strips the sequence", () => {
  assert.equal(documentNumberPrefix("PKS/WH/26-27/150"), "PKS/WH/26-27/");
  assert.equal(documentNumberPrefix("PKS/SR-RT/26-27/01"), "PKS/SR-RT/26-27/");
});

test("computeAvgCostBeforeIn reverses the weighted average", () => {
  // 10 @ 100 on hand, buy 10 @ 200 -> avg 150. Reversing must give back 100.
  const before = computeAvgCostBeforeIn({ avgAfter: 150, qtyBefore: 10, qtyIn: 10, rate: 200 });
  assert.ok(Math.abs(before - 100) < 1e-9);
});

test("computeAvgCostBeforeIn returns null when it cannot be derived", () => {
  assert.equal(computeAvgCostBeforeIn({ avgAfter: 200, qtyBefore: 0, qtyIn: 10, rate: 200 }), null);
  assert.equal(computeAvgCostBeforeIn({ avgAfter: 0, qtyBefore: 10, qtyIn: 10, rate: 0 }), null);
});
