import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { castFilterIdsForAggregate } from "../utils/listSummary.js";

const id = "507f1f77bcf86cd799439011";

test("casts tenant id strings to ObjectId for aggregate $match", () => {
  const out = castFilterIdsForAggregate({
    companyId: id,
    financialYearId: id,
    isActive: true,
    status: "active",
    partyId: { $in: [id] },
    $or: [{ invoiceNo: /abc/i }, { "customerSnapshot.name": /abc/i }],
    invoiceDate: { $gte: new Date("2026-01-01") },
  });
  assert.ok(out.companyId instanceof mongoose.Types.ObjectId);
  assert.ok(out.financialYearId instanceof mongoose.Types.ObjectId);
  assert.ok(out.partyId.$in[0] instanceof mongoose.Types.ObjectId);
  assert.equal(out.status, "active");
  assert.ok(out.$or[0].invoiceNo instanceof RegExp);
  assert.ok(out.invoiceDate.$gte instanceof Date);
});

test("leaves non-id strings and existing ObjectIds alone", () => {
  const oid = new mongoose.Types.ObjectId(id);
  const out = castFilterIdsForAggregate({ voucherNo: id, companyId: oid });
  assert.equal(out.voucherNo, id);
  assert.equal(String(out.companyId), id);
});
