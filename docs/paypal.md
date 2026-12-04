# PayPal (ENG-321)

Fiscalis reads PayPal balances and transactions from three sources. A user
can have several PayPal connections at once, for example a personal
account through Enable Banking, a business account through the REST API
and a CSV upload for an old account. Every source writes the same records
through the same code, so the sources cannot drift apart.

| Source | `source` | Ticket | Who can use it | Credentials |
| --- | --- | --- | --- | --- |
| Activity download (CSV) | `csv` | ENG-328 | everyone | none |
| PayPal REST reporting API | `paypal_api` | ENG-329 | business accounts with Transaction Search enabled | the user's own app client id and secret |
| Enable Banking (PSD2) | `enablebanking` | ENG-330 | only user ids in `ENABLE_BANKING_ALLOWED_USER_IDS` | Enable Banking session |

Status: the data model, the CSV parser, the CSV import with its card on
the banking page and the merged transactions list exist (ENG-328), and so
do the REST API source (ENG-329) and Enable Banking (ENG-330). Update this
file as the sources change.

## Data model (`frontend/convex/schema.ts`)

- **`paypalConnections`**: `userId`, `source`, `label` (optional, at most
  80 characters), `accountType` (`personal` | `business`), `status` (the
  same values as `bitpandaConnections`: `active`, `syncing`, `error`,
  `needs_reauth`, `transient_error`, `disconnected`), `credentials` and
  `session` (encrypted, see below), `consentExpiresAt` (Enable Banking, ms),
  `errorMessage` (a `userError` code), `lastSyncedAt` (the last import or
  successful sync), `syncedThrough` (REST API: end of the last
  transaction window stored, where the next sync goes on), `createdAt`,
  `updatedAt`. Indexes: `by_user`, `by_status`.
- **`paypalBalances`**: one row per connection and currency. `currentBalance`
  is signed (negative means the user owes PayPal), plus `availableBalance`
  when the source reports it. `asOf` is when the balance was true (see
  below). The base-currency fields (`valueInBaseCurrency`,
  `exchangeRateUsed`, `exchangeRateDate`, `exchangeRateSource`,
  `baseCurrency`) are stamped on write like `plaidAccounts`. Indexes:
  `by_user`, `by_connection` (`connectionId`, `currency`).
- **`paypalTransactions`**: `paypalTransactionId` (unique per connection, the
  upsert key), `date` (YYYY-MM-DD; the account's time zone from a CSV,
  UTC from the REST API, which reports no time zone), `time` (HH:MM:SS, in
  the same zone), `gross`, `fee`, `net` (signed, negative means money out),
  `currency`, `counterpartyName`, `type` and `status` (PayPal's text as
  reported), `balanceImpact` (`credit` | `debit` | `memo`),
  `referenceTransactionId`, `description`, `source` (the connection's source
  when the row was written), `importedAt`, `updatedAt`. Indexes: `by_user`,
  `by_user_date`, `by_connection_date`, `by_connection_txn`.

- **`paypalAuthStates`** (Enable Banking): an authorization started and
  not yet completed: `userId`, `state` (random, sent to `POST /auth`),
  `country`, `accountType`, `label`, `connectionId` (when reconnecting),
  `createdAt`. Indexes: `by_user`, `by_state`.

All four tables are in `USER_DATA_TABLES` (`services/privacy/userData.ts`).
The GDPR export leaves out `paypalConnections.credentials` and `.session`,
and both are removed when the account is deleted.

## One record shape, one upsert

`services/banking/paypal.ts` defines `PaypalTransactionRecord` and
`PaypalBalanceRecord`. Each source has a pure mapper in
`services/banking/paypal*.ts` that produces them:

- `paypalCsv.ts` (`parsePaypalCsv`, `decodePaypalCsv`) for the CSV export,
- `paypalRest.ts` for the REST API (ENG-329),
- `paypalEnableBanking.ts` for Enable Banking (ENG-330).

Every source then stores the records with `writePaypalData` in
`frontend/convex/paypal.ts`:

- A transaction is upserted by (`connectionId`, `paypalTransactionId`). A
  row that already holds the same record is left alone, so writing the same
  data twice changes nothing. A changed one (for example pending, then
  completed) is patched, and fields the source dropped are cleared.
- A balance replaces the stored one for its currency only if its `asOf` is
  at least as recent. An older export never rolls a balance back.
  `replaceBalances: true` (an API's complete balance list) also deletes the
  stored currencies the list does not mention. A CSV only covers a period
  and keeps them.
- A snapshot is scheduled (`scheduleSnapshot`, source `paypal`) when a
  balance changed.
- Callers validate first (`isValidPaypalWrite`): at most 2,000 transactions
  (`MAX_PAYPAL_TRANSACTIONS_PER_WRITE`) and 100 balances per call, every
  record well-formed, and each currency's balance once. The public CSV
  import turns a failure into `paypalCsvUnreadable` or
  `paypalCsvTooManyRows`. The synced sources call
  `internal.paypal.upsertPaypalData` from their actions.
- The cap comes from Convex: the upsert looks up each transaction by its
  own `by_connection_txn` range, and a function may read at most 4,096
  index ranges. A longer file or sync window is sent in several calls
  made by `chunkPaypalWrite` (`services/banking/paypal.ts`), which keeps
  the balances and `replaceBalances` for the last call, so a complete
  balance list deletes nothing before the history is stored. The convex-test
  suite runs the largest call with `transactionLimits: true`, which
  enforces the real limits; raise the cap only together with that test.

`asOf` is a day (`2026-12-01`), a local date-time from a CSV row
(`2026-12-01T08:00:00`) or an ISO instant from an API. The values are
compared as strings, and within one connection they always have the same
form.

## Net worth

PayPal balances are cash. `loadHoldings` (`frontend/convex/lib/netWorth.ts`)
maps each balance row to a holding with source and provider `paypal`,
category `cash` and subcategory `checking-accounts`, named
`<label> (<currency>)`. The one aggregator
(`services/portfolio/aggregate.ts`) totals them, so the dashboard, the cash
page (`manualHoldings`, `summary.paypalTotal`), the positions table, the
snapshots and `GET /api/v1/net-worth` all include them. There is no second
sum.

- The value is converted at today's rate, not the rate stamped on write,
  because a CSV balance is never re-synced. A currency without a rate
  counts 0, as everywhere else.
- A CSV balance is the user's own upload, like a manual record, so it has
  no `pricedAt` and does not age the net worth's `asOf`. A synced balance
  carries its sync time.
- `paypalConnections` is a `SYNC_SOURCE_TABLES` table, so the daily snapshot
  revalues foreign-currency balances.

## CSV import (ENG-328)

The user downloads the activity export in PayPal (Activity → Statements →
Activity download; in German, "Aktivitäten → Kontoauszüge →
Aktivitätsdownload"). They should pick the "balance affecting" report,
because only that one has the Balance column. The browser decodes the file
(`decodePaypalCsv`: UTF-8 with or without a BOM, UTF-16 with a BOM,
otherwise CP1252), parses it (`parsePaypalCsv`) and sends only the records
to `paypal.importCsv`, in parts of at most 2,000 transactions
(`chunkPaypalWrite`). E-mail and shipping addresses never leave the
browser. Each part is its own mutation: if one fails, the parts before it
stay stored, and importing the file again completes it.

The parser reads:

- German or English headers in any order: Datum/Date, Uhrzeit/Time,
  Zeitzone/TimeZone, Name, Typ/Type, Status, Währung/Currency, Brutto/Gross,
  Entgelt/Fee, Netto/Net, Guthaben/Balance, Transaktionscode/Transaction ID,
  Zugehöriger Transaktionscode/Reference Txn ID, Auswirkung auf
  Guthaben/Balance Impact, and Artikelbezeichnung/Item Title, Betreff/Subject
  and Hinweis/Note as the description. It needs date, currency, an amount
  and the transaction id.
- Comma, semicolon or tab as the delimiter (whichever splits the header
  most), with quoted fields that can contain line breaks.
- The decimal mark, read from the amounts (a mark followed by exactly two
  digits at the end), or from the header language when every amount is
  whole.
- Dates as DD.MM.YYYY, YYYY-MM-DD, or with slashes. Slashed dates are day
  first unless a day above 12 shows otherwise or the time zone is a US one.
- The balance per currency is the Balance column of that currency's latest
  row. Rows in the same second keep the file's order, read in the file's
  direction, since exports can be newest-first.
- A transaction id that appears twice (pending, then completed) keeps its
  latest row.

The import card (`frontend/components/atomic/organisms/paypalCard.tsx`, on
`/integrations/banking`) shows what the file holds before anything is
stored: the number of transactions and their period, rows it could not
read, and the balance per currency, or that the report has no Balance
column. The user then picks one of their CSV connections or names a new
one (label, personal or business). A file the parser does not recognise
shows `paypalCsvUnreadable`; errors from the mutation are shown through
`useErrorMessage`. The card also explains where the export is in PayPal.

`createCsvConnection` makes a `csv` connection. A CSV connection does not
count against the plan's connection limit, like the DKB depot import. The
synced sources do (`countConnections` in `frontend/convex/lib/plan.ts`).
`deleteConnection` removes the balances and the connection at once, and the
transactions in batches of 2,000 (`purgeTransactions`).

## On the banking page

`PaypalCard` lists every PayPal connection, whatever its source, with
its source and account type, its balance per currency, the last import
or sync (or its error) and a delete button, which asks first and then
calls `deleteConnection`. A synced source adds its own connect button
here; the list needs no change for it.

## Transactions list

`banking.listTransactions` returns one row shape for both tables,
`TransactionRow` (`services/banking/transactionDisplay.ts`):
`bankTransactionRow` and `paypalTransactionRow` map a stored row to it.
A PayPal row is named by its counterparty (else its description or
type), its amount is the net with the fee shown apart, and it is pending
when its status is PayPal's word for pending in any of the sources'
vocabularies (`isPaypalPending`). The page badges it "PayPal" and names
the connection in the account column.

- Every account: the two date indexes (`plaidTransactions.by_date`,
  `paypalTransactions.by_user_date`) are read as streams and merged by
  date (`mergedStream` from `convex-helpers/server/stream`), so a page
  costs its own size whatever the mix. Stream pages need the end cursor
  pinned, so `useTransactions` uses `usePaginatedQuery` from
  `convex-helpers/react`.
- One PayPal connection (`paypalConnectionId`, an account filter entry
  `paypal:<id>` on the page): `by_connection_date`.
- Search: the bank description search index ranks by best match, which
  cannot be merged with a date order, so a search over every account
  finds bank rows only and the page says so. With a PayPal connection
  chosen, the search matches counterparty, description and type in date
  order, reading at most 1,000 rows per page.

## Bank legs of PayPal payments (ENG-331)

A purchase paid through PayPal from the bank shows up twice: in PayPal
(to the merchant) and on the bank account PayPal debited. A withdrawal
from PayPal to the bank does too. The bank booking is a transfer between
the user's own accounts, so it is linked to its PayPal transaction
(`plaidTransactions.paypalMatchId`) and shown as one.

- **Matching** (`services/banking/paypalMatch.ts`,
  `matchPaypalTransactions`): a bank transaction is a PayPal leg when its
  name or merchant contains "paypal" (any case) or PayPal's SEPA creditor
  id `LU96ZZZ0000000000000000058` (any spacing). It matches a PayPal
  transaction of the same user, in any of their connections, with the
  same absolute amount (the net, to the cent) and currency (the bank
  row's, else its account's) within ±3 days (`PAYPAL_MATCH_DAYS`). Memo
  rows and zero amounts never match. Either direction works: a bank debit
  matches a PayPal payment or a top-up, a bank credit a withdrawal or a
  refund.
- **Funding legs**: PayPal books a purchase paid from the bank as the
  payment (money out) plus a deposit from the bank (money in), both with
  the bank's amount. When a bank leg has both as candidates, in one
  connection on the same day or one referring to the other, the leg with
  the bank row's direction (the payment, which names the merchant) stays
  and the other is dropped.
- **Conversions**: a purchase in another currency paid from the bank is
  booked as a deposit of +X EUR, a conversion of −X EUR and +Y USD and
  the payment of −Y USD. The EUR side of the conversion has the bank's
  amount, currency and direction, so conversion rows are never
  candidates: known by type (REST "Currency conversion", CSV "General
  Currency Conversion" / "Allgemeine Währungsumrechnung"), or under any
  other type by their other side (same connection, day and reference,
  another currency, the other way). The deposit is then the only
  candidate, and the link goes to the payment it refers to (in another
  currency, the bank's direction, within 3 days) so the bank row is named
  by the merchant; to the deposit when that payment is not stored.
- **One to one**: a bank leg is linked only when it has exactly one
  candidate and that candidate is no other bank leg's. Anything ambiguous
  (two PayPal payments of the amount, a pending and a booked copy of the
  debit, the same PayPal account connected twice) stays unlinked.
- **When** (`frontend/convex/paypal.ts`): `rematchRange` recomputes
  the links of one user's bank transactions over a span of days, 62 days
  per mutation, and writes only the links that change. It is scheduled
  by `banking.applyTransactionChanges` when a PayPal-named or linked bank
  row was added, changed or removed, and by `banking.deleteItemData` and
  `banking.reconcileAccountTransactions` when they delete one (only for
  users with a PayPal connection; a re-linked bank's old item or a stale
  `/transactions/get` row leaves its twin ambiguous until it goes), by `writePaypalData` when a PayPal transaction was added or
  changed, and once a deleted connection's transactions are all gone
  (`purgeTransactions`). A change on a day can move a link up to 9 days
  away (`paypalRematchSpan`), so the span is widened by that, and a
  recomputation reads the bank rows 6 and the PayPal rows 9 days around
  its span (`paypalMatchReadWindow`), so it gives the same answer as one
  over the whole history.
- **Backfill**: `migrations:backfillPaypalMatches` schedules the
  recomputation over each PayPal connection's days:
  `npx convex run migrations:run '{"fn": "migrations:backfillPaypalMatches"}'`.
- **Display**: `banking.listTransactions` resolves the link
  (`bankTransactionRow` with the PayPal row): the bank row is named by the
  PayPal counterparty (else its description or type), the bank's own text
  below, and carries `paypalTransfer`, which the page badges "PayPal
  transfer". A link to a row since deleted is ignored. The PayPal row is
  listed as before.
- **Spending**: there is no spending or category total over transactions
  yet. A row with `paypalTransfer` is not spending; a total added later
  must skip it, so a PayPal purchase counts once, on the PayPal side.

## PayPal REST API (ENG-329)

The user creates their own app at developer.paypal.com (a business account,
Live, with "Transaction search" enabled in the app's features) and enters
its client id and secret in the dialog the card's "Connect API" button
opens (`frontend/components/atomic/atoms/PaypalApiConnectButton.tsx`), with
a label, the account type and an optional sandbox switch.

- **Connect** (`actions/paypal.ts` `connectApi`): the plan must have a
  connection slot (`billing.assertConnectionSlot`, checked again atomically
  in `paypal.createApiConnection`, `requireConnectionSlot`). A test call
  then fetches a client-credentials token (`POST /v1/oauth2/token`), the
  balances and one day of transactions. Only then are the credentials
  stored, as JSON `{ clientId, clientSecret, sandbox }` encrypted in
  `credentials` (`frontend/convex/lib/encryption.ts`), and the first sync is
  scheduled. A refusal is a `userError`: 401 `paypalApiCredentialsRejected`,
  403 (`NOT_AUTHORIZED`) `paypalApiTransactionSearchDisabled`, which tells
  the user to enable Transaction search, a transient failure
  `paypalApiUnavailable`, anything else `paypalApiSyncFailed`.
- **Sync** (`syncConnectionInternal`, recorded in `syncRuns` as provider
  `paypal` by `withSyncRun`): a token, then the balances
  (`GET /v1/reporting/balances`, stored first with `replaceBalances` unless
  PayPal listed none, so they never wait for the history), then
  `GET /v1/reporting/transactions` page by page (500 per page,
  `total_pages`) in windows of at most 31 days (`paypalSyncWindows`). The
  first sync reads three years less a day (PayPal's limit); later ones
  start 7 days before the end of the last stored window
  (`paypalConnections.syncedThrough`, `paypalSyncStart`), since PayPal
  lists a transaction up to three hours late and a pending one settles
  later. A window PayPal answers with `RESULTSET_TOO_LARGE` is read in
  halves (`splitPaypalWindow`). Each window is written through
  `chunkPaypalWrite` and `upsertPaypalData`, then moves `syncedThrough`
  (`paypal.recordSyncProgress`). Convex stops an action after 10 minutes,
  so one action reads windows for 4 minutes (`SYNC_RUN_BUDGET_MS`) and
  schedules the rest as a new action (`resume`: from `syncedThrough`
  without the overlap); each is its own `syncRuns` row. A sync that fails
  or is cut off goes on from `syncedThrough` next time instead of starting
  over. Requests use the shared timeout and retry
  (`frontend/convex/lib/retry.ts`).
- **Mapping** (`services/banking/paypalRest.ts`): the UTC date and time of
  the transaction's initiation instant, PayPal's `±hhmm` offset applied, gross from `transaction_amount`,
  fee from `fee_amount`, net their sum, type the name of the event code's
  group (T0006 → "PayPal account-to-PayPal account payment", unknown codes
  as they are), status PayPal's code (S, P, D, V; P reads as pending), the
  counterparty from `payer_name`, the reference only for `TXN` references,
  the description from the subject, the note or the first item. No e-mail
  or address is stored. Balances are `total_balance` and
  `available_balance` per currency, `asOf` PayPal's `as_of_time` as an ISO
  instant.
- **Status**: a sync sets `syncing`, then, after its last window, `active`
  with `lastSyncedAt` (the last action's start) or the failure from
  `paypalApiFailure`: 401 and 403
  `needs_reauth` (the user is notified, `connectionStatusNotification`
  provider `paypal`), transient `transient_error`, else `error`. The
  connection keeps its last good `lastSyncedAt`. A `syncing` status not
  written to for 15 minutes (`PAYPAL_SYNC_STALE_MS`, written after every
  window) was left by an action that died: `isPaypalSyncRunning`
  (`services/banking/paypal.ts`) treats it as not running, so the sync
  button, `syncConnection` and the daily sync start it again, while a
  running sync is not started twice. The card shows the stored code in the user's language and a
  sync button per REST connection (`syncConnection`, rate limit
  `providerRefresh`). Credentials cannot be edited: the user removes the
  connection and connects again.
- **Schedule**: "Sync all" and the daily sync (`actions/syncAll.ts`) run
  `actions/paypal.syncAllForUserInternal` after Bitpanda; a failed PayPal
  sync tags the snapshot partial. The "Sync all" toast does not name
  PayPal yet (`services/portfolio/syncOutcome.ts`).
- Errors are logged through `describeError`. `PaypalHttpError` carries the
  status and PayPal's error name only, never the body or a credential.
  `paypalConnections.credentials` is part of the key rotation
  (`frontend/convex/secretRotation.ts`), and so is Enable Banking's
  `session` (reported as `paypalConnections.session`).

## Enable Banking (ENG-330)

Enable Banking is a licensed account information service (PSD2). Its free
"restricted" mode only reads accounts the app's owner linked, so the
source is gated: `enableBankingConfig` (`services/banking/paypalEnableBanking.ts`)
opens it only to user ids in `ENABLE_BANKING_ALLOWED_USER_IDS` (a
comma-separated list) when `ENABLE_BANKING_APP_ID` and
`ENABLE_BANKING_PRIVATE_KEY` are set. The key is the application's RSA
private key as PEM, given raw, with its line breaks written as `\n`, or
base64-encoded. `paypal.enableBankingAvailable` tells the card whether to
show the button; every public action checks the gate again, and the daily
sync skips the connections of a user who left the list. Redirects need
`SITE_URL` (https), and Enable Banking must have
`<SITE_URL>/integrations/paypal/callback` among the app's redirect URLs.
PayPal is listed in the 30 EEA countries (`ENABLE_BANKING_PAYPAL_COUNTRIES`,
checked 2026-12-04; no UK, no US), personal and business, with consent for
at most 180 days.

- **Requests** (`frontend/convex/actions/enableBanking.ts`): every call
  carries a fresh JWT, header `{ typ: "JWT", alg: "RS256", kid: <app id> }`,
  body `{ iss: "enablebanking.com", aud: "api.enablebanking.com", iat, exp }`
  with one hour to live (`enableBankingJwt`, signed with node:crypto).
  Timeouts, 429 and 5xx are retried (`frontend/convex/lib/retry.ts`),
  except `POST /auth` and `POST /sessions`, which run once: a retry of
  `/sessions` would send a code Enable Banking already used. An
  error is an `EnableBankingHttpError` with the status and Enable Banking's
  error code only; logged paths name the endpoint, never a session or
  account id.
- **Connect** (`startAuth`): it and `completeAuth` spend a `providerLink`
  rate-limit token (`services/security/rateLimit.ts`), and a failed call
  says `enableBankingAuthFailed` (there is no connection yet that a later
  sync would retry). The plan must have a connection slot. A random
  state (32 bytes) is stored in `paypalAuthStates`, bound to the user,
  with the country, account type and label. `POST /auth` asks for
  `{ access: { valid_until: now + 180 days - 1 minute }, aspsp: { name:
  "PayPal", country }, state, redirect_url, psu_type }`, and the browser
  goes to the URL it returns. The dialog
  (`frontend/components/atomic/atoms/PaypalEnableBankingConnectButton.tsx`)
  offers the countries by name, Germany first.
- **Callback** (`/integrations/paypal/callback`, `completeAuth`): the page
  hands `code` and `state` to the action. The state is consumed once, only
  by the user who started it, within 30 minutes
  (`ENABLE_BANKING_AUTH_TTL_MS`); anything else is
  `enableBankingStateInvalid`. `POST /sessions { code }` returns the
  session: its id and account uids are stored as JSON, encrypted, in
  `session`; `access.valid_until` becomes `consentExpiresAt`. IBANs, names
  and addresses in the answer are not kept. A session that cannot be
  stored (no accounts, `enableBankingNoAccounts`; no plan slot left since
  the start; the reconnected connection removed meanwhile) is closed
  again at once. A refusal by the user
  (`error=access_denied`) is shown by the page without a call.
- **Sync** (`syncConnectionInternal`, `syncRuns` provider
  `paypal-enablebanking`): for every account, `GET
  /accounts/{uid}/balances`, stored first as the complete list
  (`replaceBalances`), then `GET /accounts/{uid}/transactions` from 90
  days back (today included, `date_from`, PSD2's limit without the user
  present), page by page by `continuation_key` (at most 100 pages). The
  transactions go through `chunkPaypalWrite` and `upsertPaypalData`.
- **Mapping**: per account and currency the balance of the first type
  listed among CLBD, ITBD, XPCD, ITAV, CLAV (else any), available from
  ITAV, CLAV or FWAV; accounts in one currency add up (an account without
  an available part adds its balance to the available sum, which is kept
  when any account reported one, so the order does not matter). `asOf` is the
  request time. A transaction's id is `entry_reference` (PayPal's own
  id); a booked one without it gets `EB-` and a hash of its day, amount,
  counterparty and text (numbered when repeated in one read), a pending
  one without it is left out, since its booked version would come back
  under another id. The amount is signed by `credit_debit_indicator`
  (DBIT is money out, CRDT money in; without either it keeps its own
  sign), fee 0, the day the booking date (else transaction,
  else value date), no time. The counterparty is the creditor of money
  out and the debtor of money in, the type the bank transaction code's
  description, the description the remittance information (else the
  note), the status Enable Banking's code (PDNG reads as pending;
  CNCL, RJCT and SCHD are memo).
- **Consent**: a sync after `consentExpiresAt`, a 401, or an ended
  session (`EXPIRED_SESSION`, `REVOKED_SESSION`, `CLOSED_SESSION`,
  `SESSION_DOES_NOT_EXIST`, `ASPSP_PSU_ACTION_REQUIRED`,
  `ASPSP_ACCOUNT_NOT_ACCESSIBLE`) sets `needs_reauth` with
  `paypalConsentExpired`, which notifies the user (`connectionReauth`). A
  successful sync within 7 days of the end of consent sends the bank
  consent warning (`consentNotification`, `consentExpiring`, once per
  end date). The card shows the end of consent from 30 days before
  (`consentNotice`, as the bank card) and a Reconnect button then or when
  the connection needs it: it starts `startAuth` with the connection's
  id, and `completeAuth` gives that connection the new session and closes
  the old one. A busy bank (`ASPSP_TIMEOUT`, `ASPSP_RATE_LIMIT_EXCEEDED`,
  `ASPSP_ERROR`, 429, 5xx, network) is `transient_error`
  (`enableBankingUnavailable`), anything else `error`
  (`enableBankingSyncFailed`).
- **Schedule**: the card's sync button and "Sync all" / the daily sync go
  through `actions/paypal.ts` (`syncConnection`,
  `syncAllForUserInternal`), which run the Enable Banking sync for these
  connections.
- **Removal**: `deleteConnection` schedules `closeSessionInternal`
  (`DELETE /sessions/{id}`), which ends the consent at PayPal as well.
  Deleting the account closes every Enable Banking session first
  (`revokeSessionsForUser`, from `account.ts` `revokeProviderAccess`); a
  session still open after a transient failure stops a user's deletion,
  as an unrevoked Plaid item does. A session that has ended already
  counts as closed.
