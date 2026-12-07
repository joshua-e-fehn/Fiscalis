# Contracts Recognition & Tracking — Research, Architecture & Implementation Plan

> **Status:** Phase 0 merged (`#208`); Phase 1 merged (`#211`); Phase 2 implemented on branch `feat/contracts-phase-2`.
> **Scope:** Purely transaction-derived detection of recurring outgoing contracts **and** recurring incoming payments (salary, retainers, rental income) from **Plaid + PayPal** (`paypalMatchId` deduplicated), surfaced under **Tools → Contracts** (`/contracts`) with Merge/Split workflows, Loan linking, Upcoming Renewal Calendar, EU/UK/US bank holiday calendars, proactive in-app notifications (price hikes, overdue, Kündigungsfrist deadlines), calibration telemetry, and optional globally-cached LLM merchant labeling.
> **Model policy:** 100% local, deterministic/statistical Best-of-3 Hybrid core (civil-calendar bounded DP with EU TARGET2 + UK BACS + US ACH holiday calendars + Poisson null-model LLR + circular phase $\bar{R}$; periodicity-first + SEPA `MREF` + temporal-overlap-guarded 1D log-amount sub-clustering), augmented optionally by anonymized, globally cached LLM merchant labeling (`merchantKnowledge`, zero PII/amounts/dates).

---

## 1. Codebase Grounding (`origin/main` Baseline)

Fiscalis already has a strong banking foundation built in ENG-230, ENG-240, and ENG-328–331:

| Capability | Current State on `origin/main` | Implication for Contracts |
|---|---|---|
| **Incremental Plaid sync** | `actions/plaid.ts` (`syncItemTransactions`) + `services/banking/transactionSync.ts` already use `/transactions/sync`, cursor persistence (`plaidItems.transactionsCursor`), `MUTATION_DURING_PAGINATION` restarts, and batched upserts/removals. | Phase 0 extends this pipeline rather than replacing it. |
| **Daily cron fan-out** | `actions/syncAll.ts` (`scheduledDailySync`) already fans out per user with `ctx.scheduler.runAfter` (`USER_SYNC_STAGGER_MS = 1_000`) and a 15-minute fallback snapshot. `syncAccountsForUserAdmin` schedules `syncItemTransactions` per item. | Scaling foundation is already in place. |
| **Plaid webhooks** | `http.ts` (`POST /plaid-webhook`) + `actions/plaid.ts` (`receiveWebhook`) already verify webhooks and trigger `syncItemTransactions` on `SYNC_UPDATES_AVAILABLE`, plus track `consentExpiresAt` / `disconnectExpectedAt`. | Freshness and EU consent-expiry signals are already available. |
| **PayPal bank-leg matching** | `services/banking/paypalMatch.ts` + `paypal.ts` (`rematchRange`) link bank PayPal debits to `paypalTransactions` via `plaidTransactions.paypalMatchId`. | Huge advantage for Phase 1: matched bank PayPal legs are already identified as transfers, and the true merchant lives in `paypalTransactions`. |
| **Indexed transaction queries** | `banking.ts` (`listTransactions`) uses `by_date`, `by_account_date`, and `search_name` with pagination. | No full-table scans on UI reads. |
| **Loans table** | `loans` stores `lender`, `scheduledPayment`, `paymentFrequency`, `nextPaymentDate`. | Phase 2 can link detected loan/mortgage debits to avoid double-counting. |

### Gaps Addressed in Phase 0
1. **`transactions.days_requested: 730`:** `createLinkToken` did not request 730 days (Plaid defaults to 90 days, which cannot detect quarterly/annual contracts, and Plaid does not allow increasing `days_requested` on an already-initialized Item).
2. **Legacy item re-link flow:** Existing items linked before Phase 0 need a guided re-link (new Plaid Link with `days_requested: 730` that replaces the legacy item without consuming an extra plan connection slot).
3. **Immediate initial transaction sync on link:** `exchangeToken` synced accounts and took a snapshot, but did not schedule `syncItemTransactions` immediately.
4. **High-signal Plaid transaction fields:** `plaidTransactions` did not persist `authorizedDate`, `pendingTransactionId`, `merchantEntityId`, `pfcPrimary`, `pfcDetailed`, `paymentChannel`, `transactionCode`, `originalDescription` (crucial for German/EU SEPA remittance fields `CRED`/`MREF`/`SVWZ`), `counterpartyName`, or `counterpartyEntityId`.
5. **History coverage metadata on `plaidItems`:** `transactionsDaysRequested`, `transactionsHistoryComplete`, and `transactionsEarliestDate` are needed so Phase 1 knows whether an item has enough history to evaluate quarterly/annual contracts or whether a silence is a feed gap rather than a cancellation.

---

## 2. Underlying Recognition Models & Pipeline (Phase 1 Core)

### 2.1 Why a Pure Statistical Pipeline (No LLM in Phase 1, No Plaid Add-on)

| Paradigm | Strengths | Weaknesses | Role in Fiscalis |
|---|---|---|---|
| **Deterministic rules** | Fast, zero runtime cost, 100% explainable, easy to unit-test. | Brittle on descriptor drift, variable bills, jitter, and multi-plan merchants. | Stage 0–1 filters & normalization. |
| **Statistical calendar & amount modeling** | Merchant-agnostic, works at $n = 2\text{–}24$, handles jitter, variable bills, misses, and price steps; deterministic & private. | Blind to semantics for single-occurrence annual bills without priors. | **Core Phase 1 engine (`services/contracts/`).** |
| **Supervised ML (GBDT / Platt / Isotonic)** | High ceiling once labeled user feedback exists. | Cold start: requires hundreds/thousands of labeled streams; separate evaluation pipeline. | **Phase 2+ calibration** once HITL confirm/dismiss logs accumulate. |
| **LLM semantic labeling** | Strong on obscure merchant names and cold-start annual categorization. | Ongoing cost, latency, privacy (descriptors leave system), poor date arithmetic. | **Deferred** (re-evaluate after Phase 1 real-data review). |
| **Plaid Recurring Transactions API** | Turnkey. | Paid per-item add-on, limited EU/SEPA coverage, black box, no custom merge/split/override rules. | Not used. |

### 2.2 Six-Stage Detection Pipeline (`services/contracts/`)

All stages are pure TypeScript functions with zero Convex/Next.js imports, deterministic with an injected `asOf` (`now`) date, and operating in **integer minor units** per currency.

```
plaidTransactions (+ paypalTransactions in Phase 1.5/2) + plaidAccounts + plaidItems + contractRules
  │
  ▼
[Stage 0] Canonicalization, Coverage & Noise Filtering (preprocess.ts)
  • effectiveDate = authorizedDate ?? date (eliminates weekend posting drift)
  • Exclude pending rows; collapse pending→posted pairs via pendingTransactionId
  • Collapse rapid retries (same merchant + amount within ≤ 5–10d → role: "retry")
  • Pair full refunds (opposite sign, same merchant within ≤ 14d → exclude paid cycle)
  • Hard-filter non-contracts:
      - inflows (amount < 0)
      - own-account transfers (equal/opposite across user's plaidAccounts within ±3d)
      - matched PayPal bank legs (paypalMatchId != null → avoid double-counting)
      - Plaid PFC TRANSFER_IN / TRANSFER_OUT / LOAN_PAYMENTS_CREDIT_CARD_PAYMENT / INCOME
      - ATM withdrawals & P2P (exception: fixed monthly standing order / rent P2P → Review)
  │
  ▼
[Stage 1] Locale-Aware Descriptor Normalization (normalize.ts)
  • NFKC + casefold + umlaut folding
  • Extract SEPA structured tokens BEFORE stripping:
      - Creditor ID (CRED), Mandate Reference (MREF), End-to-End Ref (EREF), IBAN
      - `creditorId + mandateRef` is a near-exact contract key for EU direct debits
  • Strip bank/rail noise: SEPA, BASISLASTSCHRIFT, DAUERAUFTRAG, POS, VISA, MC,
    ACH, DBT, SVWZ, dates, card masks, branch/store #s, legal forms (GmbH, AG, Inc, Ltd)
  • Extract payment facilitators: PAYPAL *, APPLE.COM/BILL, AMZN MKTP, GOOGLE *,
    KLARNA, STRIPE, ADYEN, SQ *, SUMUP *
      - Keep `facilitator` attribute; if a sub-merchant remains, key on sub-merchant
      - If opaque (e.g., bare `APPLE.COM/BILL`), mark `isOpaqueFacilitator = true`
  • Merchant key precedence:
      1. plaid.merchantEntityId (or counterpartyEntityId)
      2. SEPA creditorId (+ mandateRef when separating policies)
      3. normalized merchantName / counterpartyName
      4. normalized token signature of originalDescription ?? name
  • Union-find fuzzy merge within first-token blocks (token Jaccard ≥ 0.80 or
    Jaro-Winkler ≥ 0.88, guarded against short strings < 5 chars)
  • Apply user `merge` (must-link) and `split` (cannot-link) rules
  │
  ▼
[Stage 2] Periodicity-First Grouping & Multi-Contract Sub-Clustering (subcluster.ts)
  • Partition by (merchantKey, currency)
  • Step A: Test the whole merchant stream for periodicity first.
      → If it fits a clean cadence, keep as one stream (protects variable utility bills).
  • Step B: If multimodal (MAD(ln a) > 0.15 or isOpaqueFacilitator), run 1D log-amount
    clustering penalized by BIC (k ∈ {1..4}) + billing-day phase check:
      - Temporal-overlap guard: ONLY accept a split into k > 1 streams if sub-clusters
        overlap in calendar time (concurrent subscriptions, e.g. Apple €2.99 + €19.95)
        OR have tight internal CV (< 5%) AND distinct day-of-month phases.
      - Strictly non-overlapping tight price levels (all €12.99 before June, €15.99 after)
        are NEVER split — they remain one stream for Stage 4 step-change detection.
  • Step C: Sequential descriptor-drift check (two disjoint streams with compatible
    cadence and amount within ±3% → propose merge in Review).
  │
  ▼
[Stage 3] Calendar-Aware Cadence Inference vs. Chance Baseline (cadence.ts)
  • Candidate discrete periods:
      weekly (7d), biweekly (14d), four_weekly (28d), semi_monthly (1st/15th),
      monthly, bi_monthly, quarterly, semi_annual, annual
  • Expected dates generated in civil-calendar space (month-end clamping for 29/30/31
    + next-business-day roll for weekends; DE/US holidays in Phase 2).
  • Bounded dynamic programming matches sorted charges to expected slots using
    Huber loss over business-day residuals, allowing missed cycles k ∈ {1, 2, 3}
    with an observable-cycle miss penalty.
  • Disambiguate monthly vs. four_weekly via stability: monthly has high circular
    day-of-month concentration R̄ = (1/n)|Σ exp(i·2π·dom/30.44)| ≥ 0.80;
    four_weekly has stable day-of-week.
  • Null-model rejection (kills groceries & coffee shops):
      - Compare periodic mixture likelihood against memoryless Poisson (Δ ~ Exp(λ),
        gap CV ≈ 1) and the merchant's unscheduled visit frequency.
      - Log-likelihood ratio (LLR) becomes a core scoring feature.
  │
  ▼
[Stage 4] Decoupled Amount & Step-Change Modeling (amount.ts)
  • Compute robust location (median) and robust CV = 1.4826 * MAD / median.
  • Exclude an off-level first charge (€0–€1 or < 85% of post-first median when n ≥ 3)
    from variance, tagging it `trial` or `proration`.
  • 1D step-change scan (for n ≥ 4): if a split point k yields two tight halves
    (CV_pre < 4%, CV_post < 4%, |Δmedian|/median ≥ 4%) with ≥ 2 consecutive charges
    at the new level → classify as `stepped`, preserve contract identity, update
    expectedAmount to post-change median, and emit a price-change event.
  • Amount classes:
      - `fixed`: CV ≤ 2–3%
      - `stepped`: piecewise constant with confirmed price change
      - `fx_drift`: 3–10% CV with non-round cents or cross-currency settlement
      - `variable`: > 10% CV (allowed when timing fit is strong) → forecast via
        EWMA / median of last 6 charges with a [min, max] MAD band
  │
  ▼
[Stage 5] Calibrated Scoring, Orthogonal Lifecycle & Reconciliation (scoring.ts, reconcile.ts)
  • Three independent fields:
      1. Recurrence evidence: logistic score p = σ(w·x) + human-readable reason codes
      2. User decision: `unreviewed | confirmed | dismissed`
      3. Payment lifecycle: `candidate | active | overdue | paused | ended | stale`
  • Stale-feed protection: if the item is in `error` / `pending_reauth` or
    `transactionsSyncedAt < nextExpectedDate`, mark `stale` and FREEZE missed-cycle
    counting so EU consent expiry or sync outages never look like cancellations.
  • Stable identity across re-runs: match re-detected series to existing contract IDs
    by transaction-ID overlap (Jaccard ≥ 0.5), falling back to (merchantKey, cadence).
  • Apply user rules & locked field overrides before persisting.
```

---

## 3. Edge Cases & Mitigations

| Edge Case | Mitigation |
|---|---|
| **Variable-amount bills** (utilities, electricity, telecom, metered SaaS) | Periodicity is tested *before* amount clustering; timing and amount scores are decoupled; forecasted via last-6 median / EWMA with a min–max range band. |
| **FX drift** (USD subscription billed to EUR account) | Compare in `currency` (`iso_currency_code`) when stored; otherwise `fx_drift` class tolerates 3–10% CV without downgrading recurrence confidence. |
| **Weekends, holidays, 28–31d months** | Prefer `authorizedDate` over posted `date`; civil-calendar month addition with month-end clamping + business-day roll (±3–4 business days monthly tolerance). |
| **Biweekly vs. semi-monthly vs. four-weekly** | Compare fixed 14d/28d weekday-anchored hypotheses against calendar-anchored 1st/15th and day-of-month hypotheses via BIC. |
| **Trials, proration, expiring promos, price hikes** | €0–€1 or prorated first charge tagged `trial`/`proration` and excluded from amount CV; 2 consecutive charges at a new tight level trigger `stepped` price-change event while keeping the same contract ID. |
| **Multiple contracts at one merchant** (Apple, Amazon, PayPal, insurer with 2 policies) | Opaque facilitators never collapse into a single key; SEPA `MREF` separates policies; overlapping-time 1D log-amount + phase sub-clustering splits concurrent plans. A single bundled debit stays one stream (never fabricate component prices). |
| **Descriptor / facilitator changes** (`SPOTIFY` → `PAYPAL *SPOTIFY`) | Facilitator stripping maps both to `spotify`; PayPal bank-leg matching (`paypalMatchId`) prevents double-counting; disjoint sequential streams with compatible cadence & amount trigger a Merge suggestion. |
| **Groceries, coffee, fuel, transfers, CC autopays, ATM** | Stage 0 hard filters (`TRANSFER_*`, CC payments, own-account pairs, `paypalMatchId`) + Poisson/unscheduled-visit null model + in-store retail penalty. Fixed monthly standing orders/P2P rent route to Review. |
| **Retries, failed payments, refunds** | Debit + reversal + re-debit within ≤ 10d collapses to one `retry` occurrence; full refunds within ≤ 14d remove paid support for that cycle. |
| **Cancellation vs. pause vs. bank sync outage** | 1 missed fresh cycle → `overdue`; 2 missed *observable* cycles → `ended`; resumption after gap → `paused` → `active`; if item is `error`/`pending_reauth` or stale → `stale` (missed-cycle counter frozen). |
| **Cold start & single-occurrence annual contracts** | Phase 0 requests 730 days (`days_requested: 730`) for new/re-linked items so annuals have $n = 2$. Single-charge annuals only enter **Needs Review** when backed by strong local priors (insurance PFC, annual/yearly/Jahresbeitrag keywords, known annual merchants). |

---

## 4. Uncertainty Modeling & Human-in-the-Loop (HITL) UX

### 4.1 Confidence Tiers
Until calibrated on real user feedback, scores are treated as rankings — show plain-language explanations (*"Monthly around the 4th · €14.99 exact · 9 charges"*), not raw percentages:

| Tier | Criteria (Initial Launch Defaults) | UX Treatment |
|---|---|---|
| **Auto-displayed (High)** | $p \ge 0.80\text{–}0.85$, ≥ 3 supported charges, clear advantage over null model, fresh coverage | Listed in **Active Contracts** and counted in monthly/annual KPI totals. |
| **Needs Review** | $0.45 \le p < 0.80$ (or 2 plausible charges, or strong-prior single annual) | Shown in a dedicated **Needs Review** inbox with 1-click **Confirm** / **Not a Contract** + uncertainty reason. **Excluded from KPI totals until confirmed.** |
| **Suppressed (Low)** | $p < 0.45$ | Hidden by default; searchable if user manually adds a contract from transactions. |

### 4.2 Three-Layer Architecture (User Feedback Survives Re-Detection)
1. **Evidence:** `plaidTransactions` (raw source of truth).
2. **Detections:** `contracts` + `contractTransactions` (regenerable by the engine).
3. **Decisions:** `contractRules` (`confirm`, `dismiss`, `merge`, `split`/pinned txns) + `overrides` / `lockedFields` on `contracts` (same pattern as `userCategoryOverride` in `classification.ts`).

| User Action | Persisted Effect | Behavior on Future Re-Detection |
|---|---|---|
| **Confirm** | `userStatus: "confirmed"`, `include` rule | Never hidden or dropped; lifecycle & totals still update. |
| **Dismiss** | `userStatus: "dismissed"`, `exclude` tombstone rule | Permanently suppressed (undoable from Dismissed tab). |
| **Edit field** | Written to `overrides` / `lockedFields` | Display uses `override ?? detected`; engine never overwrites locked fields. |
| **Merge** | `merge` must-link rule combining merchant keys/signatures | Future charges from either descriptor attach to the surviving contract ID. |
| **Split / Move** | Pinned rows in `contractTransactions` + cannot-link rule | Pinned assignments win over auto-clustering. |
| **Mark Cancelled** | `overrides.endedOn` + `lifecycleState: "ended"` | Stays ended unless a *new* charge arrives after `endedOn` → prompts *"Resumed?"*. |

### 4.3 Calibration & Launch Gate (Phase 2)
- Log confirm/dismiss outcomes with snapshots of the scoring feature vector.
- Once a few hundred labeled streams exist, fit Platt scaling (later isotonic calibration) on time-separated user splits, targeting **≥ 95% precision** on auto-displayed streams.

---

## 5. Planned Convex Schema & Code Layout (Phase 1 & Phase 2)

### 5.1 Phase 1 Tables (`frontend/convex/schema.ts`)
- **`contracts`**: `userId`, `source` (`detected | manual`), `merchantKey`, `mergedKeys?`, `displayName`, `category`, `cadence`, `anchorDay?`, `amountModel` (`fixed | stepped | fx_drift | variable`), `expectedAmount`, `amountLow?`, `amountHigh?`, `currency`, `monthlyEquivalent`, `annualEquivalent`, `firstChargeDate`, `lastChargeDate`, `nextExpectedDate?`, `occurrenceCount`, `lifecycleState`, `confidence`, `confidenceTier`, `confidenceReasons`, `userStatus`, `overrides?`, `lockedFields`, `linkedLoanId?`, `engineVersion`, `createdAt`, `updatedAt`.
  - Indexes: `by_user`, `by_user_status`, `by_user_state`, `by_user_merchant`.
- **`contractTransactions`**: `userId`, `contractId`, `txnKey` (`"plaid:<id>"` or `"paypal:<id>"`), `date`, `amount`, `role` (`charge | trial | proration | retry | refund | manual`), `pinned`.
  - Indexes: `by_contract` (`["contractId", "date"]`), `by_user_txn` (`["userId", "txnKey"]`).
- **`contractRules`**: `userId`, `kind` (`confirm | dismiss | merge | split | alias`), `merchantKeys`, `scope?`, `targetContractId?`, `amountMin?`, `amountMax?`, `createdAt`.
  - Indexes: `by_user`, `by_user_target`.
- **`contractDetectionState`**: `userId`, `engineVersion`, `lastRunAt`, `lastProcessedDate?`, `status`, `historyDays?`.
  - Index: `by_user`.

### 5.2 Pure Engine (`services/contracts/`)
- Modules: `types.ts`, `config.ts`, `calendar.ts`, `preprocess.ts`, `normalize.ts`, `subcluster.ts`, `cadence.ts`, `amount.ts`, `lifecycle.ts`, `scoring.ts`, `reconcile.ts`, `merchantSeed.ts`, `index.ts`.
- Vitest verification (`cd services && bun run test`):
  - 150+ real-style DE SEPA + US card + facilitator descriptor normalization cases.
  - Seeded synthetic stream benchmark gating **≥ 95% precision** (top tier) and **≥ 85% recall** (monthly, $n \ge 3$).
  - Property/invariance tests: input-order independence, replay idempotency, stable IDs across price steps/descriptor drift, HITL override preservation, performance budget (< 200 ms for 10k transactions).

### 5.3 UI (`/contracts` Page)
- Route: `frontend/app/(root)/contracts/page.tsx` + `frontend/hooks/convex/contracts.ts` + sidebar entry in `navigationSidebar.tsx`.
- Sections:
  1. `PageHeader` with `"Re-scan"` and `"+ Add Manual"` actions.
  2. KPI summary strip (Monthly Committed, Annualized, Upcoming 30 Days, Needs Review — grouped by currency or converted via `useDisplayCurrency`).
  3. **Needs Review** collapsible inbox (1-click Confirm / Dismiss with evidence summary).
  4. Contracts list/grid filterable by state (`Active`, `Needs Review`, `Paused / Ended`, `Dismissed`) and category.
  5. Detail sheet/drawer: charge timeline & price-change history (Recharts), plain-language detection reasons, inline edit, cancel/restore, and (Phase 2) merge/split + loan linking.
  6. Honest empty/coverage states: no bank connected, history still importing, < 90 days history, or item needs re-auth.

---

## 6. Phased Rollout & Cost Estimates

### 6.1 Phases
- **Phase 0 — Transaction Data Foundation (Implemented now):**
  - Request `transactions.days_requested: 730` in `createLinkToken`.
  - Guided re-link flow for legacy Plaid items (`transactionsDaysRequested < 730`) that replaces the old item without consuming an extra connection slot.
  - Trigger `syncItemTransactions` immediately on `exchangeToken`.
  - Persist enriched Plaid transaction fields (`authorizedDate`, `pendingTransactionId`, `merchantEntityId`, `pfcPrimary`, `pfcDetailed`, `paymentChannel`, `transactionCode`, `originalDescription`, `counterpartyName`, `counterpartyEntityId`) and pass `include_original_description: true` to `/transactions/sync`.
  - Track item coverage (`transactionsDaysRequested`, `transactionsHistoryComplete`, `transactionsEarliestDate`) on `plaidItems`.
  - *(Already complete on `origin/main`: `/transactions/sync` cursor pagination, `scheduledDailySync` scheduler fan-out, Plaid webhooks, indexed `listTransactions`.)*
- **Phase 1 — MVP Contracts Engine & `/contracts` Page (~20–30 dev days, 3–4 PRs):**
  - `services/contracts/` pure engine + Vitest benchmark suite.
  - Convex schema (`contracts`, `contractTransactions`, `contractRules`, `contractDetectionState`), incremental detection trigger after `syncItemTransactions`, and public queries/mutations.
  - `/contracts` page with KPIs, Active list, Needs Review inbox, detail drawer, and Confirm/Dismiss/Edit/Manual-add.
- **Phase 2 — Hardening, Workflows & Calibration (~10–20 dev days, 3–4 PRs):**
  - Merge/Split UI, Loan linking (`linkedLoanId` to `loans`), price-hike & overdue notifications (`notifications.ts`), PayPal-direct recurring contracts (`paypalTransactions`), DE/US holiday calendars, Platt/isotonic calibration from user feedback, and optional product decision on cached LLM enrichment.

### 6.2 Incremental Monthly Operating Costs (USD)

*Assumptions: ~100 new bank transactions/user/month, ~1.5 connected Items/user, incremental detection (only re-evaluating dirty blocks / recent window after syncs that changed non-pending transactions), 100% local statistical engine ($0 LLM).*

| Scale (Bank-Connected Active Users) | Convex (Incremental Detection) | Convex (Full Nightly Rebuild) | LLM (Local Statistical) | Plaid Incremental |
|---:|---:|---:|---:|---:|
| **100 users** | ~$0 (within quota) | ~$0 | $0 | `150 × f × p` |
| **1,000 users** | ~$0–$5 | ~$3–$6 | $0 | `1,500 × f × p` |
| **10,000 users** | **~$6–$15** (up to ~$58 full marginal) | ~$45–$80 | $0 | `15,000 × f × p` |

*Plaid billing note:* `PLAID_PRODUCTS` already defaults to `["transactions"]`. If existing items are already billed for Transactions (`f = 0`), incremental Plaid cost is **$0**. If items become newly billable (`f > 0`), Plaid bills per eligible linked item even when inactive — verify your Plaid contract before fleet-wide expansion.
