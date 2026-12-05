# PayPal (ENG-321)

Fiscalis reads PayPal balances and transactions from three sources. A user
can have several PayPal connections at once, for example a personal
account through Enable Banking, a business account through the REST API
and a CSV upload for an old account. Every source writes the same records
through the same code, so the sources cannot drift apart.

| Source | `source` | Ticket | Who can use it | Credentials |
| --- | --- | --- | --- | --- |
| Activity download (CSV) | `csv` | ENG-328 | everyone | none |
| PayPal REST reporting API | `paypal_api` | PR3 | business accounts with Transaction Search enabled | the user's own app client id and secret |
| Enable Banking (PSD2) | `enablebanking` | PR4 | only user ids in `ENABLE_BANKING_ALLOWED_USER_IDS` | Enable Banking session |

Status: the data model, the CSV parser, the CSV import with its card on
the banking page and the merged transactions list exist (ENG-328). The
REST API and Enable Banking are still to be built. Update this file as
they land.

## Data model (`frontend/convex/schema.ts`)

- **`paypalConnections`**: `userId`, `source`, `label` (optional, at most
  80 characters), `accountType` (`personal` | `business`), `status` (the
  same values as `bitpandaConnections`: `active`, `syncing`, `error`,
  `needs_reauth`, `transient_error`, `disconnected`), `credentials` and
  `session` (encrypted, see below), `consentExpiresAt` (Enable Banking, ms),
  `errorMessage` (a `userError` code), `lastSyncedAt` (the last import or
  successful sync), `createdAt`, `updatedAt`. Indexes: `by_user`,
  `by_status`.
- **`paypalBalances`**: one row per connection and currency. `currentBalance`
  is signed (negative means the user owes PayPal), plus `availableBalance`
  when the source reports it. `asOf` is when the balance was true (see
  below). The base-currency fields (`valueInBaseCurrency`,
  `exchangeRateUsed`, `exchangeRateDate`, `exchangeRateSource`,
  `baseCurrency`) are stamped on write like `plaidAccounts`. Indexes:
  `by_user`, `by_connection` (`connectionId`, `currency`).
- **`paypalTransactions`**: `paypalTransactionId` (unique per connection, the
  upsert key), `date` (YYYY-MM-DD in the account's time zone), `time`
  (HH:MM:SS), `gross`, `fee`, `net` (signed, negative means money out),
  `currency`, `counterpartyName`, `type` and `status` (PayPal's text as
  reported), `balanceImpact` (`credit` | `debit` | `memo`),
  `referenceTransactionId`, `description`, `source` (the connection's source
  when the row was written), `importedAt`, `updatedAt`. Indexes: `by_user`,
  `by_user_date`, `by_connection_date`, `by_connection_txn`.

All three tables are in `USER_DATA_TABLES` (`services/privacy/userData.ts`).
The GDPR export leaves out `paypalConnections.credentials` and `.session`,
and both are removed when the account is deleted.

## One record shape, one upsert

`services/banking/paypal.ts` defines `PaypalTransactionRecord` and
`PaypalBalanceRecord`. Each source has a pure mapper in
`services/banking/paypal*.ts` that produces them:

- `paypalCsv.ts` (`parsePaypalCsv`, `decodePaypalCsv`) for the CSV export,
- `paypalApi.ts` for the REST API (PR3),
- `paypalEnableBanking.ts` for Enable Banking (PR4).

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

## PayPal REST API (PR3)

The user creates their own app at developer.paypal.com (a business account
with Transaction Search enabled) and enters its client id and secret. These
are stored encrypted per connection in `credentials`
(`frontend/convex/lib/encryption.ts`). The client-credentials token is
fetched from `https://api-m.paypal.com` (a sandbox toggle is optional).
Balances come from `GET /v1/reporting/balances` and transactions from
`GET /v1/reporting/transactions` in windows of at most 31 days, each
written through `chunkPaypalWrite` like a CSV. Errors that
are caught go through `describeError` or `redactSecrets`. Add
`paypalConnections.credentials` to the key rotation in
`frontend/convex/secretRotation.ts` with it (and `session` with Enable
Banking).

## Enable Banking (PR4)

This source is gated. It is hidden and rejected unless the user id is in
`ENABLE_BANKING_ALLOWED_USER_IDS` (a comma-separated list) and both
`ENABLE_BANKING_APP_ID` and `ENABLE_BANKING_PRIVATE_KEY` are set. The key is
a PEM, given raw or base64-encoded. The default ASPSP is
`{ name: "PayPal", country: "DE" }`, and the country can be chosen from the
EEA list. The callback page is `/integrations/paypal/callback`
(`frontend/app/(root)/integrations/...`). The session id is stored encrypted
in `session`, and the end of consent in `consentExpiresAt`.
