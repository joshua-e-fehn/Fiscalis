# Contracts Feature — Linear Workflow (Phase 0 → Phase 2)

> **Note:** Linear is not connected to this environment's issue tracker (only GitHub is configured on the T3 Code MCP bridge). Use the structured epic and tickets below to create the Phase 0 → Phase 2 workflow in Linear directly.

---

## Epic: Automatic Contract Recognition & `/contracts` Page

**Goal:** Automatically recognize recurring contracts (subscriptions, utilities, insurance, rent, telecom, memberships, loans) purely from a user's transaction history and surface them on a dedicated `/contracts` page with confidence tiers and durable human-in-the-loop controls.

**Architecture reference:** `docs/contracts.md`
**Model policy:** 100% local, deterministic/statistical detection in Phase 1 (no external LLM calls).

---

## Phase 0 — Transaction Data Foundation (In Progress / Implemented)

### `CON-01` — Enrich Plaid transaction ingestion & coverage tracking
- **Status:** In Progress (implemented on `neon/contracts-phase-0`)
- **Scope:**
  - Request `transactions: { days_requested: 730 }` in `actions/plaid.ts` (`createLinkToken`) so newly linked items receive up to 24 months of history (required for quarterly & annual contract detection).
  - Pass `options: { include_original_description: true }` in `plaidClient.transactionsSync` to preserve raw EU/DE SEPA remittance strings (`CRED`, `MREF`, `SVWZ`).
  - Persist optional high-signal fields on `plaidTransactions`: `authorizedDate`, `pendingTransactionId`, `merchantEntityId`, `pfcPrimary`, `pfcDetailed`, `paymentChannel`, `transactionCode`, `originalDescription`, `counterpartyName`, `counterpartyEntityId`.
  - Track coverage metadata on `plaidItems`: `transactionsDaysRequested`, `transactionsHistoryComplete`, `transactionsEarliestDate`.
  - Schedule `syncItemTransactions` immediately inside `exchangeToken` after a bank is linked.
- **Acceptance Criteria:**
  - Pure mapper `toPlaidTransactionRecord` unit-tested in `services/banking/transactionSync.test.ts`.
  - `bun run check` (`lint`, `typecheck`, `test:convex`, `test:services`) passes cleanly.

### `CON-02` — Guided re-link flow for legacy Plaid Items (< 730-day history)
- **Status:** In Progress (implemented on `neon/contracts-phase-0`)
- **Scope:**
  - Support `replacingItemId` in `createLinkToken` and `exchangeToken` so existing users can re-link a legacy bank connection with 730-day history without being blocked by their plan's connection slot limit.
  - Once the replacement Item is saved and synced, automatically revoke the legacy Item at Plaid (`itemRemove`) and clean up its local records.
  - Display a non-intrusive "Extend transaction history (up to 2 years)" banner with a Re-link button on `BankAccountsCard` for items where `transactionsDaysRequested` is absent or `< 730`, localized across `en` and `de` (with fallback).
- **Acceptance Criteria:**
  - Re-linking a legacy item at connection-limit capacity succeeds and replaces the old item cleanly.
  - Newly linked items (`transactionsDaysRequested >= 730`) do not show the re-link banner.

### `CON-03` — Daily sync scheduler fan-out verification
- **Status:** Verified complete on `origin/main`
- **Notes:** `scheduledDailySync` in `frontend/convex/actions/syncAll.ts` already fans out per user via `ctx.scheduler.runAfter` (`USER_SYNC_STAGGER_MS = 1_000`) with a 15-minute fallback snapshot, and `syncAccountsForUserAdmin` schedules `syncItemTransactions` per item asynchronously.

---

## Phase 1 — MVP Local Contract Recognition Engine & `/contracts` Page

### `CON-10` — Pure contract detection engine: preprocessing, SEPA/US normalization & grouping
- **Blocked by:** `CON-01`
- **Estimate:** 4–5 days
- **Scope:**
  - Create `services/contracts/` (`types.ts`, `config.ts`, `preprocess.ts`, `normalize.ts`, `subcluster.ts`).
  - Pending deduplication, retry/refund collapsing, own-account transfer & `paypalMatchId` filtering.
  - DE/EU SEPA token extraction (`CRED`, `MREF`, `EREF`), facilitator stripping (`PAYPAL *`, `APPLE.COM/BILL`, `AMZN`, `GOOGLE *`, `KLARNA`, `STRIPE`), union-find fuzzy merging.
  - Periodicity-first grouping + temporal-overlap-guarded 1D log-amount sub-clustering.
  - Unit tests with 150+ DE SEPA and US card descriptor fixtures.

### `CON-11` — Pure contract detection engine: calendar cadence, amount/step-change, scoring & reconciliation
- **Blocked by:** `CON-10`
- **Estimate:** 5–6 days
- **Scope:**
  - Implement `calendar.ts`, `cadence.ts`, `amount.ts`, `lifecycle.ts`, `scoring.ts`, `reconcile.ts`, `index.ts`.
  - Civil-calendar slot matching (bounded DP + Huber loss, month-end clamping, business-day roll), circular day-of-month concentration $\bar{R}$, and Poisson / unscheduled-visit null-model rejection.
  - Decoupled amount modeling (`fixed`, `stepped`, `fx_drift`, `variable`), trial/proration exclusion, and 2-charge step-change detection.
  - Orthogonal lifecycle state machine with `stale` freeze when item is `error`/`pending_reauth` or unsynced.
  - Stable contract identity via transaction-ID Jaccard overlap + HITL rule reconciliation.
  - Seeded synthetic benchmark test gating **≥ 95% precision** (top tier) and **≥ 85% recall** (monthly, $n \ge 3$), plus < 200 ms budget for 10k transactions.

### `CON-12` — Convex schema, incremental detection runner & HITL mutations
- **Blocked by:** `CON-11`
- **Estimate:** 3–4 days
- **Scope:**
  - Add `contracts`, `contractTransactions`, `contractRules`, `contractDetectionState` tables to `frontend/convex/schema.ts`.
  - Implement `frontend/convex/contracts.ts` queries (`list`, `summary`, `detail`) and mutations (`confirm`, `dismiss`, `restore`, `updateOverrides`, `markCancelled`, `createManual`).
  - Schedule incremental detection after `syncItemTransactions` writes non-pending changes; clean up contract links in `banking.deleteItemData` and account deletion.
  - Convex integration tests in `frontend/convex/tests/contracts.test.ts` (ownership, idempotency, override persistence, disconnect cleanup).

### `CON-13` — `/contracts` page UI, hooks & navigation
- **Blocked by:** `CON-12`
- **Estimate:** 5–6 days
- **Scope:**
  - Add `frontend/hooks/convex/contracts.ts` and sidebar entry in `navigationSidebar.tsx`.
  - Build `frontend/app/(root)/contracts/page.tsx`: KPI strip (monthly/annualized/upcoming 30d/needs review), **Needs Review** inbox with 1-click Confirm/Dismiss, filterable Active/Paused/Dismissed list, detail drawer with Recharts charge timeline + plain-language reasons + inline edit/cancel/manual-add.
  - Clear empty & coverage states (no bank linked, < 90d history, stale/reauth item).

---

## Phase 2 — Advanced Workflows, Calibration & Cross-Source Integration (Implemented on `feat/contracts-phase-2`)

### `CON-20` — Merge & split contract workflows
- **Status:** Done (implemented on `feat/contracts-phase-2`)
- **Scope:** 1-click Merge suggestions (`services/contracts/suggestions.ts`), `contracts.merge` must-link rules, and `contracts.splitTransactions` pinned-transaction splitting inside the `/contracts` detail dialog.

### `CON-21` — Loan linking & double-count clarity
- **Status:** Done (implemented on `feat/contracts-phase-2`)
- **Scope:** `linkedLoanId` on `contracts`, 1-click Loan-link suggestions matching `/liabilities/loans` (lender + `scheduledPayment` ±5%), clickable **"Linked to Loan"** badge, and Loan picker in detail dialog.

### `CON-22` — Price-change, overdue & Kündigungsfrist notifications + Upcoming Calendar + Sidebar move
- **Status:** Done (implemented on `feat/contracts-phase-2`)
- **Scope:**
  - Added `contractAlert` type + `contractPriceChange`, `contractOverdue`, and `contractCancellationDeadline` (14d/3d daily cron at 07:00 UTC) notifications in `services/notifications/notifications.ts` and `crons.ts`.
  - Moved `Contracts` to `navigationTools` in `navigationSidebar.tsx` and polished `/contracts` with category icons and an **Upcoming Calendar** view.

### `CON-23` — EU/UK/US bank holiday calendars, feedback calibration telemetry & optional cached LLM enrichment
- **Status:** Done (implemented on `feat/contracts-phase-2`)
- **Scope:**
  - Added ECB TARGET2 / EU, UK BACS, and US Federal Reserve ACH holiday calendars to `services/contracts/calendar.ts`.
  - Added GDPR-registered `contractFeedback` table logging anonymized feature snapshots on Confirm/Dismiss.
  - Added optional globally-cached LLM merchant labeling (`actions/contracts.ts` + `merchantKnowledge` table, reusing `CONTRACTS_LLM_*` / `GOALS_LLM_*`, sending only PII-redacted merchant tokens).
