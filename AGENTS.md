# Billing-App-B — Agent Guide

Node/Express + MongoDB/Mongoose API for BROZCO accounting/billing. Pair with `../Billing-App-F`.

## Stack

- ESM (`"type": "module"`), Express 5, Mongoose 9, Socket.io
- Entry: `server.js` → `app.js`; domain code under `modules/<area>/`
- Shared: `utils/`, `middlewares/`, `config/`, `socket/`, `tests/`

## Architecture

- One module folder ≈ routes + controller + service + model
- Tenant scope on almost every query: `companyId`, `branchId`, `financialYearId`
- Mutations that touch stock/ledgers use `utils/withTransaction.js`
- Journal postings live in `modules/accounting/journal/` — do not invent parallel ledgers
- List sort for vouchers/invoices: `utils/documentSort.js` → `transactionListSort` (`createdAt: -1`, `_id: -1`). Reports may sort by document date then `createdAt`/`_id`
- Permissions: `settings/rolePermission.model.js` + `customRole.model.js` store **plain objects** (`Mixed`), not Mongoose `Map` — keys contain dots (`dashboard.view`)

## Hard rules

1. Preserve double-entry, GST math, document numbering, FY isolation
2. No force-push / destructive DB ops / schema migrations without approval
3. Reuse `ApiError`, `ApiResponse`, `asyncHandler`, sanitize helpers
4. Do not break existing API response shapes used by the frontend
5. Prefer fixing in service layer; keep controllers thin
6. After behavior changes, update this file and `PRODUCTION_READINESS_REPORT.md` when relevant

## Invoice deletion (approved)

`DELETE /api/sales/:id` — roles `admin`/`super_admin` only, FY must be open. Blocked if paid/returned/allocated. In one transaction: stock back via `adjustment_in`, journal reversed, snapshot saved in `DeletedDocument` (`modules/audit`), invoice hard-deleted. Numbering derives from the latest remaining invoice, so deleting the **last** invoice frees its number; deleting an earlier one leaves a gap. Sales invoices only (not purchase/returns/vouchers).

## Report/list contract notes

- Invoice/return list services also select `roundOff`; list `summary.discountAmount` feeds the "Total Discount" card.
- Purchase / purchase-return reports return per-row `discountAmount`, `roundOff` and `summary.totalDiscount`.
- Item-wise history rows carry document `roundOff` only on the first line of each document (round-off is document-level).

## Common pitfalls

| Issue | Fix |
| --- | --- |
| Same-day vouchers out of order | Use `transactionListSort`, not date-only sort |
| Role permissions save fails on `.` keys | Never use `Map` for permission maps |
| `/branches` list | Returns a **plain array**, not `{ data, total }` |
| List Grand Total page-only | Document/expense lists return `summary` via `utils/listSummary.js` (full filter) |
| Aggregate `$match` returns 0 / nothing | Mongoose does **not** cast aggregate filters; tenant ids are strings. Wrap with `castFilterIdsForAggregate` (`utils/listSummary.js`) or `new ObjectId()` |

## Commands

```bash
npm run dev          # nodemon
npm test             # node --test tests/**/*.test.js
```

Env: copy `.env.example`. Never commit secrets.

## Docs to keep in sync

- `AGENTS.md` (this file) — agent workflow + invariants
- `PRODUCTION_READINESS_REPORT.md` — production checklist / known gaps
