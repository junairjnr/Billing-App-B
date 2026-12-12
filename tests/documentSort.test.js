import test from "node:test";
import assert from "node:assert/strict";
import {
  compareByDateThenCreated,
  transactionListSort,
} from "../utils/documentSort.js";

test("transaction lists sort by last save, then later id", () => {
  assert.deepEqual(transactionListSort, { createdAt: -1, _id: -1 });
});

test("same voucher date keeps the later save first", () => {
  const rows = [
    {
      _id: "000000000000000000000012",
      date: "2026-07-04",
      createdAt: "2026-07-04T08:00:00.000Z",
      no: 12,
    },
    {
      _id: "000000000000000000000013",
      date: "2026-07-04",
      createdAt: "2026-07-04T09:00:00.000Z",
      no: 13,
    },
    {
      _id: "000000000000000000000011",
      date: "2026-06-25",
      createdAt: "2026-06-25T09:00:00.000Z",
      no: 11,
    },
  ];

  rows.sort(compareByDateThenCreated("date"));
  assert.deepEqual(
    rows.map((row) => row.no),
    [13, 12, 11]
  );
});

test("same date and same time keeps the later record first", () => {
  const sameTime = "2026-07-04T10:00:00.000Z";
  const rows = [
    { _id: "000000000000000000000012", date: "2026-07-04", createdAt: sameTime, no: 12 },
    { _id: "000000000000000000000013", date: "2026-07-04", createdAt: sameTime, no: 13 },
    { _id: "000000000000000000000011", date: "2026-06-25", createdAt: sameTime, no: 11 },
  ];

  rows.sort(compareByDateThenCreated("date"));
  assert.deepEqual(
    rows.map((row) => row.no),
    [13, 12, 11]
  );
});
