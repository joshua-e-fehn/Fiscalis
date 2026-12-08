import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
	closeResolutionValidator,
	metalPriceCoreFields,
	metalPriceSnapshotFields,
} from "./lib/metalPriceValidators";
import {
	capitalFlowValidator,
	manualAssetFields,
} from "./lib/manualAssetValidators";
import { pieFields } from "./lib/pieValidators";
import { securityMetadataFields } from "./lib/securityMetadataValidators";
import { investmentSettingsValidator } from "./lib/investmentSettingsValidator";
import {
	syncProviderValidator,
	syncRunStatusValidator,
	syncTriggerValidator,
} from "./lib/syncRunValidators";
import {
	DAY_COUNT_CONVENTIONS,
	LOAN_PAYMENT_FREQUENCIES,
	LOAN_PAYMENT_TYPES,
	LOAN_STATUSES,
	LOAN_TYPES,
	PREPAYMENT_EFFECTS,
} from "../../services/finance/loanScheduleService";
import { NOTIFICATION_TYPES } from "../../services/notifications/notifications";
import {
	PAYPAL_ACCOUNT_TYPES,
	PAYPAL_BALANCE_IMPACTS,
	PAYPAL_SOURCES,
} from "../../services/banking/paypal";
import {
	CONTRACT_AMOUNT_MODELS,
	CONTRACT_CADENCES,
	CONTRACT_CATEGORIES,
	CONTRACT_CONFIDENCE_TIERS,
	CONTRACT_DIRECTIONS,
	CONTRACT_LIFECYCLE_STATES,
	CONTRACT_RULE_KINDS,
	CONTRACT_SOURCES,
	CONTRACT_TXN_ROLES,
	CONTRACT_USER_STATUSES,
} from "../../services/contracts/types";

// Loan enums are declared once in the loan engine; these validators derive
// from the same const arrays
const oneOf = <T extends string>(values: readonly T[]) =>
	v.union(...values.map((value) => v.literal(value)));
export const loanTypeValidator = oneOf(LOAN_TYPES);
export const loanPaymentFrequencyValidator = oneOf(LOAN_PAYMENT_FREQUENCIES);
export const loanStatusValidator = oneOf(LOAN_STATUSES);
export const loanPaymentTypeValidator = oneOf(LOAN_PAYMENT_TYPES);
export const prepaymentEffectValidator = oneOf(PREPAYMENT_EFFECTS);
export const dayCountValidator = oneOf(DAY_COUNT_CONVENTIONS);
export const notificationTypeValidator = oneOf(NOTIFICATION_TYPES);
export const paypalSourceValidator = oneOf(PAYPAL_SOURCES);
export const paypalAccountTypeValidator = oneOf(PAYPAL_ACCOUNT_TYPES);
export const paypalBalanceImpactValidator = oneOf(PAYPAL_BALANCE_IMPACTS);
export const contractDirectionValidator = oneOf(CONTRACT_DIRECTIONS);
export const contractCategoryValidator = oneOf(CONTRACT_CATEGORIES);
export const contractCadenceValidator = oneOf(CONTRACT_CADENCES);
export const contractAmountModelValidator = oneOf(CONTRACT_AMOUNT_MODELS);
export const contractLifecycleStateValidator = oneOf(CONTRACT_LIFECYCLE_STATES);
export const contractUserStatusValidator = oneOf(CONTRACT_USER_STATUSES);
export const contractConfidenceTierValidator = oneOf(CONTRACT_CONFIDENCE_TIERS);
export const contractTxnRoleValidator = oneOf(CONTRACT_TXN_ROLES);
export const contractRuleKindValidator = oneOf(CONTRACT_RULE_KINDS);
export const contractSourceValidator = oneOf(CONTRACT_SOURCES);

export const contractOverridesValidator = v.object({
	displayName: v.optional(v.string()),
	category: v.optional(contractCategoryValidator),
	cadence: v.optional(contractCadenceValidator),
	expectedAmount: v.optional(v.number()),
	nextExpectedDate: v.optional(v.string()),
	endedOn: v.optional(v.string()),
	noticePeriodDays: v.optional(v.number()),
	contractEndDate: v.optional(v.string()),
	notes: v.optional(v.string()),
});

/** Retirement plan: how a funding category grows (FundingTreatment in retirementService). */
export const retirementFundingTreatmentValidator = v.union(
	v.literal("growth"),
	v.literal("moderate"),
	v.literal("inflation"),
	v.literal("exclude"),
);

/** Retirement plan: one pension source (PensionSource in retirementService). */
export const retirementPensionSourceValidator = v.object({
	label: v.string(),
	monthlyAmount: v.number(),
	// Absent = gross (the plan's deduction rate is taken off).
	gross: v.optional(v.boolean()),
	// Absent = indexed to inflation until retirement.
	indexed: v.optional(v.boolean()),
});

export default defineSchema({
	// ═══════════════════════════════════════════════════════════════
	// BANKING (Plaid)
	// ═══════════════════════════════════════════════════════════════

	plaidItems: defineTable({
		userId: v.string(), // Clerk user ID
		accessToken: v.string(), // Encrypted with AES-256-GCM
		itemId: v.string(), // Plaid item ID
		institutionId: v.optional(v.string()),
		institutionName: v.optional(v.string()),
		institutionLogo: v.optional(v.string()), // Base64-encoded PNG from Plaid
		institutionPrimaryColor: v.optional(v.string()), // Hex color code from Plaid (e.g., "#004966")
		status: v.union(
			v.literal("active"),
			v.literal("error"),
			v.literal("pending_reauth"),
		),
		errorCode: v.optional(v.string()),
		// /transactions/sync position (actions/plaid.ts syncItemTransactions);
		// absent until the item's first sync, which reads the full history
		transactionsCursor: v.optional(v.string()),
		transactionsSyncedAt: v.optional(v.number()),
		// History depth requested at link time (e.g., 730 days for contracts
		// Phase 0); absent or < 730 on legacy items prompts a history re-link
		transactionsDaysRequested: v.optional(v.number()),
		// True once Plaid reported HISTORICAL_UPDATE_COMPLETE on initial sync
		transactionsHistoryComplete: v.optional(v.boolean()),
		// Earliest observed transaction date (YYYY-MM-DD) for this item
		transactionsEarliestDate: v.optional(v.string()),
		// Atomically set when a history re-link claims this item's connection slot
		replacedByItemId: v.optional(v.string()),
		// End of the user's consent per Plaid (consent_expiration_time, ms),
		// mirrored on each balance sync and by the PENDING_EXPIRATION webhook;
		// absent when consent does not expire (ENG-240)
		consentExpiresAt: v.optional(v.number()),
		// Expected disconnect after a PENDING_DISCONNECT webhook (ms); cleared
		// when the user renews in update mode
		disconnectExpectedAt: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_item", ["itemId"]),

	plaidAccounts: defineTable({
		userId: v.string(),
		itemId: v.string(), // Reference to plaidItems.itemId
		accountId: v.string(), // Plaid account ID
		name: v.string(),
		officialName: v.optional(v.string()),
		type: v.string(), // checking, savings, credit, investment, etc.
		subtype: v.optional(v.string()),
		mask: v.optional(v.string()), // Last 4 digits
		currentBalance: v.optional(v.number()),
		availableBalance: v.optional(v.number()),
		currency: v.string(),
		lastSynced: v.number(),
		// Classification fields
		investmentCategory: v.optional(v.string()), // "cash", "liabilities", etc.
		investmentSubcategory: v.optional(v.string()), // "checking-accounts", "credit-cards", etc.
		classificationSource: v.optional(v.string()), // "auto", "user_override", "admin"
		classificationRule: v.optional(v.string()), // Rule ID that matched
		userCategoryOverride: v.optional(v.string()), // User's manual category override
		userSubcategoryOverride: v.optional(v.string()), // User's manual subcategory override
		// Currency conversion fields, stamped at sync time
		// (services/finance/currency.ts bankAccountBaseFields)
		valueInBaseCurrency: v.optional(v.number()), // Balance in EUR; absent when the currency has no rate
		exchangeRateUsed: v.optional(v.number()), // EUR per unit at sync time
		exchangeRateTimestamp: v.optional(v.number()), // DEPRECATED - no longer written
		exchangeRateDate: v.optional(v.string()), // Day of the rate (YYYY-MM-DD); absent for identity/fallback
		exchangeRateSource: v.optional(
			v.union(
				v.literal("identity"),
				v.literal("market"),
				v.literal("stale"),
				v.literal("fallback"),
				v.literal("unknown"),
			),
		), // "stale": mirrored rate older than 7 days; "unknown": currency missing or without a rate
		baseCurrency: v.optional(v.string()), // "EUR"
	})
		.index("by_user", ["userId"])
		.index("by_item", ["itemId"])
		.index("by_account", ["accountId"])
		.index("by_category", ["userId", "investmentCategory"])
		.index("by_subcategory", [
			"userId",
			"investmentCategory",
			"investmentSubcategory",
		]),

	plaidTransactions: defineTable({
		userId: v.string(),
		accountId: v.string(),
		plaidTransactionId: v.string(),
		// Absent on rows stored by /transactions/get, before ENG-230
		itemId: v.optional(v.string()),
		amount: v.number(), // Plaid sign: positive = money out of the account
		currency: v.optional(v.string()), // ISO 4217 (or Plaid's unofficial code)
		date: v.string(), // ISO date string (YYYY-MM-DD)
		authorizedDate: v.optional(v.string()), // Authorization date (YYYY-MM-DD)
		pendingTransactionId: v.optional(v.string()), // Replaced pending txn id
		name: v.string(),
		merchantName: v.optional(v.string()),
		merchantEntityId: v.optional(v.string()), // Canonical Plaid merchant entity id
		category: v.optional(v.string()),
		pfcPrimary: v.optional(v.string()), // personal_finance_category.primary
		pfcDetailed: v.optional(v.string()), // personal_finance_category.detailed
		paymentChannel: v.optional(v.string()), // online | in store | other
		transactionCode: v.optional(v.string()), // direct debit | standing order | transfer | ...
		originalDescription: v.optional(v.string()), // Raw bank remittance text (SEPA CRED/MREF/SVWZ)
		counterpartyName: v.optional(v.string()), // Primary Plaid counterparty name
		counterpartyEntityId: v.optional(v.string()), // Primary Plaid counterparty entity id
		pending: v.boolean(),
		syncedAt: v.number(),
		// The ISIN of a securities trade settled on the account (a DKB
		// "Wertp.Abrechn." booking, services/banking/securityTrades.ts),
		// set when stored; depot holdings are derived from these rows
		securityIsin: v.optional(v.string()),
		// The PayPal transaction this row is the bank leg of (a payment
		// PayPal debited from the account, or a withdrawal to it), set by
		// paypal.ts rematchRange (services/banking/paypalMatch.ts); such a row is a
		// transfer, not spending
		paypalMatchId: v.optional(v.id("paypalTransactions")),
	})
		.index("by_user", ["userId"])
		.index("by_user_security", ["userId", "securityIsin"])
		.index("by_security", ["securityIsin"])
		.index("by_account", ["accountId"])
		.index("by_account_date", ["accountId", "date"])
		.index("by_account_synced", ["accountId", "syncedAt"])
		.index("by_date", ["userId", "date"])
		.index("by_plaid_id", ["plaidTransactionId"])
		// Description search on the Transactions page (banking.listTransactions)
		.searchIndex("search_name", {
			searchField: "name",
			filterFields: ["userId", "accountId"],
		}),

	// Securities trades of a bank depot imported from the bank's own export
	// (a DKB "Umsatzliste" CSV, services/banking/dkbCsv.ts), because Plaid
	// does not pass DKB's depot bookings on. Merged with any trade read from
	// plaidTransactions by depot and settlement reference (lib/netWorth.ts).
	depotTrades: defineTable({
		userId: v.string(),
		depot: v.string(),
		reference: v.string(), // the bank's settlement reference
		tradeDate: v.string(), // YYYY-MM-DD
		wkn: v.string(),
		isin: v.string(),
		name: v.string(),
		side: v.union(v.literal("buy"), v.literal("sell")),
		quantity: v.number(),
		cash: v.number(), // paid or received, positive, fees included
		currency: v.string(),
		importedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_reference", ["userId", "depot", "reference"]),

	// ═══════════════════════════════════════════════════════════════
	// PAYPAL (docs/paypal.md)
	// ═══════════════════════════════════════════════════════════════
	// A user may hold several connections at once (a personal account via
	// Enable Banking, a business account via the REST API, CSV uploads).
	// Every source maps to the records of services/banking/paypal.ts and
	// writes through one upsert (paypal.ts writePaypalData). Balances are
	// cash in net worth (lib/netWorth.ts).

	paypalConnections: defineTable({
		userId: v.string(),
		source: paypalSourceValidator,
		label: v.optional(v.string()),
		accountType: paypalAccountTypeValidator,
		// As bitpandaConnections: needs_reauth = credentials or consent
		// rejected, transient_error = retried by the next sync
		status: v.union(
			v.literal("active"),
			v.literal("error"),
			v.literal("needs_reauth"),
			v.literal("transient_error"),
			v.literal("syncing"),
			v.literal("disconnected"),
		),
		// Encrypted (lib/encryption.ts), never returned to the client:
		// paypal_api the app's client id + secret (JSON), enablebanking the
		// session id and account uids (JSON)
		credentials: v.optional(v.string()),
		session: v.optional(v.string()),
		// Enable Banking: end of the user's consent (ms; access.valid_until)
		consentExpiresAt: v.optional(v.number()),
		errorMessage: v.optional(v.string()), // a userError code
		lastSyncedAt: v.optional(v.number()), // last import or successful sync
		// paypal_api: end (ms) of the last transaction window stored. A sync
		// cut off part-way goes on from here instead of starting over
		syncedThrough: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_status", ["userId", "status"]),

	// One row per connection and currency
	paypalBalances: defineTable({
		userId: v.string(),
		connectionId: v.id("paypalConnections"),
		currency: v.string(), // ISO 4217
		currentBalance: v.number(), // signed; negative = owed to PayPal
		availableBalance: v.optional(v.number()),
		// When the balance was true (paypal.ts PaypalBalanceRecord.asOf); a
		// stored balance is only replaced by one at least as recent
		asOf: v.string(),
		// Base-currency fields, stamped when written like plaidAccounts
		// (services/finance/currency.ts bankAccountBaseFields); net worth
		// re-stamps them at today's rate, since a CSV balance is never
		// re-synced
		valueInBaseCurrency: v.optional(v.number()),
		exchangeRateUsed: v.optional(v.number()),
		exchangeRateDate: v.optional(v.string()),
		exchangeRateSource: v.optional(
			v.union(
				v.literal("identity"),
				v.literal("market"),
				v.literal("stale"),
				v.literal("fallback"),
				v.literal("unknown"),
			),
		),
		baseCurrency: v.optional(v.string()),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_connection", ["connectionId", "currency"]),

	paypalTransactions: defineTable({
		userId: v.string(),
		connectionId: v.id("paypalConnections"),
		source: paypalSourceValidator, // the connection's, when written
		paypalTransactionId: v.string(), // unique per connection (upsert key)
		date: v.string(), // YYYY-MM-DD, the account's time zone
		time: v.optional(v.string()), // HH:MM:SS
		gross: v.number(), // signed: negative = money out
		fee: v.number(),
		net: v.number(),
		currency: v.string(),
		counterpartyName: v.optional(v.string()),
		type: v.optional(v.string()), // PayPal's type text, as reported
		status: v.optional(v.string()), // PayPal's status text, as reported
		balanceImpact: v.optional(paypalBalanceImpactValidator),
		referenceTransactionId: v.optional(v.string()),
		description: v.optional(v.string()),
		importedAt: v.number(), // first stored
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_date", ["userId", "date"])
		.index("by_connection_date", ["connectionId", "date"])
		.index("by_connection_txn", ["connectionId", "paypalTransactionId"]),

	// Enable Banking authorizations started and not yet completed (ENG-330):
	// the random `state` sent to POST /auth, bound to the user who started
	// it. The callback consumes it once, within ENABLE_BANKING_AUTH_TTL_MS
	paypalAuthStates: defineTable({
		userId: v.string(),
		state: v.string(),
		country: v.string(),
		accountType: paypalAccountTypeValidator,
		label: v.optional(v.string()),
		// Set when reconnecting an existing connection
		connectionId: v.optional(v.id("paypalConnections")),
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_state", ["state"]),

	// ═══════════════════════════════════════════════════════════════
	// BROKERS (SnapTrade)
	// ═══════════════════════════════════════════════════════════════

	// SnapTrade user registration (one per Fiscalis user)
	// SnapTrade requires registering users on their platform first
	snaptradeUsers: defineTable({
		userId: v.string(), // Clerk user ID
		snaptradeUserId: v.string(), // SnapTrade's user identifier
		snaptradeUserSecret: v.string(), // Encrypted user secret
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_snaptrade_user", ["snaptradeUserId"]),

	// Broker connections (one per connected brokerage)
	brokerConnections: defineTable({
		userId: v.string(), // Clerk user ID
		snaptradeUserId: v.string(), // Reference to snaptradeUsers
		authorizationId: v.string(), // SnapTrade's connection/authorization ID
		brokerName: v.string(), // e.g., "Interactive Brokers", "Fidelity"
		brokerSlug: v.string(), // e.g., "INTERACTIVE_BROKERS", "FIDELITY"
		brokerLogo: v.optional(v.string()), // URL to broker logo
		status: v.union(
			v.literal("connected"),
			v.literal("error"),
			v.literal("reauth_required"),
			// A timeout, rate limit or 5xx; the next sync retries
			v.literal("transient_error"),
			v.literal("syncing"),
			v.literal("disconnected"),
		),
		errorMessage: v.optional(v.string()),
		lastSyncAt: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_authorization", ["authorizationId"])
		.index("by_status", ["userId", "status"]),

	// Brokerage accounts (multiple per connection)
	brokerAccounts: defineTable({
		userId: v.string(), // Clerk user ID
		connectionId: v.id("brokerConnections"), // Reference to connection
		snaptradeAccountId: v.string(), // SnapTrade's account identifier
		name: v.string(), // Account name
		accountNumber: v.optional(v.string()), // Masked account number
		accountType: v.string(), // "MARGIN", "CASH", "TFSA", "RRSP", "401K", etc.
		balance: v.optional(v.number()), // Total account value
		cash: v.optional(v.number()), // Available cash
		currency: v.string(), // Account currency
		institutionName: v.optional(v.string()), // Broker name (denormalized)
		lastSyncAt: v.optional(v.number()),
		createdAt: v.number(),
		// When the account's whole activity history was last fetched with
		// each activity's security type and option contract (ENG-400). Unset:
		// the next sync fetches the whole history once, backfilling them.
		activitiesTypedAt: v.optional(v.number()),
		// Cash classification fields (for uninvested cash tracking)
		cashInvestmentCategory: v.optional(v.string()), // "cash" or "liabilities" (if margin)
		cashInvestmentSubcategory: v.optional(v.string()), // "broker-cash" or "margin-loans"
		// "reported" broker cash, or "residual" = total minus positions
		// (services/brokers/snaptradePosition.ts snaptradeAccountFields)
		cashSource: v.optional(v.union(v.literal("reported"), v.literal("residual"))),
		// Base-currency fields, stamped at sync time
		// (services/finance/currency.ts brokerAccountBaseFields)
		balanceCurrency: v.optional(v.string()), // Currency of balance/cash when the API reports one; else `currency`
		balanceInBaseCurrency: v.optional(v.number()), // Balance in EUR
		// The balance sums holdings with no rate into balanceCurrency, so it has
		// no EUR value; kept so a re-stamp (backfill) does not invent one
		balanceIsMixed: v.optional(v.boolean()),
		cashValueInBaseCurrency: v.optional(v.number()), // Cash value in EUR
		cashExchangeRateUsed: v.optional(v.number()), // EUR per unit at sync time
		exchangeRateDate: v.optional(v.string()), // Day of the rate (YYYY-MM-DD)
		exchangeRateSource: v.optional(
			v.union(
				v.literal("identity"),
				v.literal("market"),
				v.literal("stale"),
				v.literal("fallback"),
				v.literal("unknown"),
			),
		),
	})
		.index("by_user", ["userId"])
		.index("by_connection", ["connectionId"])
		.index("by_snaptrade_account", ["snaptradeAccountId"]),

	// Positions/Holdings
	brokerPositions: defineTable({
		userId: v.string(), // Clerk user ID
		accountId: v.id("brokerAccounts"), // Reference to account
		snaptradePositionId: v.optional(v.string()), // SnapTrade's position ID if available
		symbol: v.string(), // Ticker symbol
		symbolId: v.optional(v.string()), // SnapTrade's universal symbol ID
		name: v.optional(v.string()), // Security name
		assetType: v.string(), // "equity", "etf", "option", "bond", "mutual_fund", "cryptocurrency", "forex", "futures", "precious_metal", "other" (services/brokers/snaptradePosition.ts)
		quantity: v.number(), // Number of shares/units
		averageCostBasis: v.optional(v.number()), // Average cost per share
		totalCostBasis: v.optional(v.number()), // Total cost basis
		currentPrice: v.optional(v.number()), // Current market price
		marketValue: v.optional(v.number()), // Current market value
		currency: v.string(), // Position currency
		// Identifiers
		isin: v.optional(v.string()), // International Securities Identification Number
		cusip: v.optional(v.string()), // Committee on Uniform Securities Identification Procedures
		figi: v.optional(v.string()), // Financial Instrument Global Identifier
		// P&L
		unrealizedPL: v.optional(v.number()), // Unrealized profit/loss
		unrealizedPLPercent: v.optional(v.number()), // Unrealized P&L percentage
		dayPL: v.optional(v.number()), // DEPRECATED - never written or read; kept so stored docs validate
		dayPLPercent: v.optional(v.number()), // DEPRECATED - never written or read; kept so stored docs validate
		// Classification fields
		investmentCategory: v.optional(v.string()), // "equities", "cash", "bonds", etc.
		investmentSubcategory: v.optional(v.string()), // "stocks", "etfs", "broker-cash", etc.
		classificationSource: v.optional(v.string()), // "auto", "user_override", "admin"
		classificationRule: v.optional(v.string()), // Rule ID that matched
		userCategoryOverride: v.optional(v.string()), // User's manual category override
		userSubcategoryOverride: v.optional(v.string()), // User's manual subcategory override
		// Currency conversion fields, stamped at sync time with one rate
		// (services/finance/currency.ts positionBaseFields)
		valueInBaseCurrency: v.optional(v.number()), // Market value in EUR
		costBasisInBaseCurrency: v.optional(v.number()), // Total cost basis in EUR
		unrealizedPLInBaseCurrency: v.optional(v.number()), // valueInBaseCurrency - costBasisInBaseCurrency
		exchangeRateUsed: v.optional(v.number()), // EUR per unit at sync time
		exchangeRateTimestamp: v.optional(v.number()), // DEPRECATED - no longer written
		exchangeRateDate: v.optional(v.string()), // Day of the rate (YYYY-MM-DD)
		exchangeRateSource: v.optional(
			v.union(
				v.literal("identity"),
				v.literal("market"),
				v.literal("stale"),
				v.literal("fallback"),
				v.literal("unknown"),
			),
		),
		baseCurrency: v.optional(v.string()), // "EUR"
		// Metadata
		lastSyncAt: v.optional(v.number()),
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_account", ["accountId"])
		.index("by_symbol", ["userId", "symbol"])
		.index("by_category", ["userId", "investmentCategory"])
		.index("by_subcategory", [
			"userId",
			"investmentCategory",
			"investmentSubcategory",
		]),

	// Broker transactions/activities, synced from SnapTrade's account
	// activities (actions/snaptrade.ts syncAccountActivities); the snapshot
	// writer reads BUY/SELL rows as exact flows (services/portfolio/flows.ts)
	brokerTransactions: defineTable({
		userId: v.string(), // Clerk user ID
		accountId: v.id("brokerAccounts"), // Reference to account
		snaptradeActivityId: v.string(), // SnapTrade's activity/transaction ID
		type: v.string(), // "BUY", "SELL", "DIVIDEND", "INTEREST", "TRANSFER", "FEE", "CONTRIBUTION", "WITHDRAWAL", etc.
		symbol: v.optional(v.string()), // Ticker symbol (for trades)
		symbolId: v.optional(v.string()), // SnapTrade's universal symbol ID
		// The security's type (brokerPositions.assetType vocabulary; "option"
		// for an option's activity) and the option contract's OCC ticker, so
		// a sold-out position's rows keep their subcategory (ENG-400). Unset
		// on rows synced before; the next sync backfills them.
		assetType: v.optional(v.string()),
		optionSymbol: v.optional(v.string()),
		description: v.optional(v.string()), // Transaction description
		quantity: v.optional(v.number()), // Number of shares (for trades)
		price: v.optional(v.number()), // Price per share (for trades)
		amount: v.number(), // Total transaction amount
		currency: v.string(), // Transaction currency
		fees: v.optional(v.number()), // Transaction fees
		settlementDate: v.optional(v.string()), // Settlement date (ISO string)
		tradeDate: v.string(), // Trade/activity date (ISO string)
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_account", ["accountId"])
		// Newest activity per account: the start of an incremental fetch
		.index("by_account_date", ["accountId", "tradeDate"])
		.index("by_date", ["userId", "tradeDate"])
		.index("by_snaptrade_id", ["snaptradeActivityId"]),

	// ═══════════════════════════════════════════════════════════════
	// MANUAL ASSETS (property, vehicles, private equity, collectibles, ...)
	// ═══════════════════════════════════════════════════════════════

	// Anything no provider reports, valued by the user's own dated
	// valuations in its own currency (convex/manualAssets.ts). Counted in net
	// worth and the snapshots as the "manualAsset" source (lib/netWorth.ts).
	manualAssets: defineTable({
		userId: v.string(), // Clerk user ID
		...manualAssetFields, // category, subcategory, name, currency, valuations, ...
		// Private equity's capital calls and distributions, oldest first
		// (ENG-352, manualAssets.ts addCapitalFlow); unset = none recorded
		capitalFlows: v.optional(v.array(capitalFlowValidator)),
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_subcategory", ["userId", "category", "subcategory"]),

	// ═══════════════════════════════════════════════════════════════
	// VALUATION OVERRIDES (per-asset, ENG-239)
	// ═══════════════════════════════════════════════════════════════

	// The user's own price for one provider holding: a manual price or a
	// mark-to-model (services/pricing/valuationOverride.ts). Keyed by the
	// holding's sync-stable key, since syncs replace the holding rows;
	// applied by every net-worth figure (lib/netWorth.ts). Written by
	// convex/valuationOverrides.ts.
	valuationOverrides: defineTable({
		userId: v.string(), // Clerk user ID
		holdingKey: v.string(), // services/portfolio/flows.ts brokerPositionKey / bitpandaHoldingKey
		source: v.union(v.literal("brokerPosition"), v.literal("bitpanda")),
		symbol: v.string(), // For display after the holding is gone
		kind: v.union(v.literal("manualPrice"), v.literal("markToModel")),
		pricePerUnit: v.number(), // In `currency`, on `asOf`
		currency: v.string(),
		asOf: v.string(), // YYYY-MM-DD
		annualRatePercent: v.optional(v.number()), // markToModel only
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_key", ["userId", "holdingKey"]),

	// The user's own TER for an ETF or fund (ENG-375), used instead of
	// Yahoo's (securityMetadata.ter) wherever costs are shown. Keyed like
	// securityMetadata (the ISIN, else the provider's ticker), so it
	// survives re-syncs and applies to the security at every broker.
	// convex/terOverrides.ts.
	terOverrides: defineTable({
		userId: v.string(), // Clerk user ID
		key: v.string(), // services/pricing/yahooFundMetadata.ts securityMetadataKey
		name: v.string(), // The holding's name, for display after it is gone
		ter: v.number(), // Fraction per year (0.0022 = 0.22%)
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_key", ["userId", "key"]),

	// ═══════════════════════════════════════════════════════════════
	// PIES (Investment Strategies: target allocations, convex/pies.ts)
	// ═══════════════════════════════════════════════════════════════

	// ═══════════════════════════════════════════════════════════════
	// GOALS (earned purchases, ENG-256)
	// ═══════════════════════════════════════════════════════════════
	// A goal is bought only once its rule is met. The rule is a tree of
	// checks (services/goals/rules.ts), stored as plain data because a
	// validator cannot be recursive: every write passes parseRule. Money,
	// gains and counter pools are replayed on read from the snapshots and
	// the entries (services/goals/evaluate.ts); a purchase stores only what
	// it drew from each pool.

	goals: defineTable({
		userId: v.string(),
		name: v.string(),
		description: v.optional(v.string()),
		currency: v.string(), // a display currency; price and fixed amounts use it
		price: v.number(),
		rule: v.any(), // services/goals/rules.ts RuleNode, parsed on every write
		startDate: v.string(), // UTC day; only lots from it on count
		status: v.union(v.literal("active"), v.literal("bought"), v.literal("archived")),
		checklistDone: v.array(v.object({ itemId: v.string(), at: v.number() })),
		purchase: v.optional(
			v.object({
				date: v.string(), // UTC day
				at: v.number(),
				price: v.number(), // paid, in the goal's currency
				earned: v.boolean(), // false: bought before the rule was met
				charges: v.array(v.object({ metric: v.string(), amount: v.number() })), // EUR or counts
			}),
		),
		// Every change, oldest first: rule changes are kept with the rule before
		history: v.array(
			v.object({
				at: v.number(),
				kind: v.union(
					v.literal("created"),
					v.literal("renamed"),
					v.literal("priceChanged"),
					v.literal("ruleChanged"),
					v.literal("bought"),
					v.literal("archived"),
					v.literal("restored"),
				),
				before: v.optional(v.any()),
				after: v.optional(v.any()),
			}),
		),
		createdAt: v.number(),
		updatedAt: v.number(),
	}).index("by_user", ["userId"]),

	// Something the user attests for goals: a count (workouts) or a
	// measurement (a 10 km time)
	goalTrackers: defineTable({
		userId: v.string(),
		name: v.string(),
		kind: v.union(v.literal("count"), v.literal("measurement")),
		unit: v.optional(v.string()),
		createdAt: v.number(),
	}).index("by_user", ["userId"]),

	goalEntries: defineTable({
		userId: v.string(),
		trackerId: v.id("goalTrackers"),
		date: v.string(), // UTC day, never in the future
		value: v.number(), // a count's +N, a measurement's reading
		note: v.optional(v.string()),
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_tracker", ["trackerId"]),

	pies: defineTable({
		userId: v.string(), // Clerk user ID
		...pieFields, // name, description, slices (weights sum to 100)
		createdAt: v.number(),
		updatedAt: v.number(),
	}).index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// LOANS (Debt Management)
	// ═══════════════════════════════════════════════════════════════

	loans: defineTable({
		userId: v.string(), // Clerk user ID

		// Basic Loan Information
		name: v.string(), // User-friendly name (e.g., "Home Mortgage", "Car Loan")
		loanType: loanTypeValidator,

		// Financial Details
		originalPrincipal: v.number(), // Original loan amount
		currentBalance: v.number(), // Current outstanding balance (derived, see balanceAdjustment)
		// Manual balance edits on top of the recorded payments:
		// currentBalance = originalPrincipal - Σ principal repaid + balanceAdjustment
		// (deriveLoanBalance). Unset until migrations:backfillLoanBalanceAdjustment.
		balanceAdjustment: v.optional(v.number()),
		annualInterestRate: v.number(), // Interest rate as decimal (e.g., 0.05 for 5%)
		currency: v.string(), // ISO currency code

		// Term & Schedule
		termMonths: v.number(), // Original loan term in months
		paymentFrequency: loanPaymentFrequencyValidator,
		scheduledPayment: v.number(), // Regular payment amount (INTEREST_ONLY_THEN: the post-grace payment)
		// Interest accrual convention of each period; unset = flat periods
		// (rate / payments per year, as 30/360)
		dayCount: v.optional(dayCountValidator),

		// Dates
		startDate: v.string(), // Loan start date (ISO)
		expectedEndDate: v.string(), // Original expected end date (ISO)
		actualEndDate: v.optional(v.string()), // Actual end date if paid off
		nextPaymentDate: v.string(), // Next scheduled payment date

		// Interest-Only Specific
		gracePeriods: v.optional(v.number()), // For INTEREST_ONLY_THEN type

		// Prepayment Rules
		maxAnnualPrepaymentRate: v.optional(v.number()), // Max prepayment as % of principal
		prepaymentPenaltyRate: v.optional(v.number()), // Penalty rate for prepayment

		// Contract Details
		lender: v.optional(v.string()), // Bank/lender name
		contractNumber: v.optional(v.string()), // Loan/contract number
		collateral: v.optional(v.string()), // What secures the loan

		// Status
		status: loanStatusValidator,

		// Notes
		notes: v.optional(v.string()), // Contract-specific comments/notes

		// Metadata
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_status", ["userId", "status"])
		.index("by_next_payment", ["userId", "nextPaymentDate"]),

	loanPayments: defineTable({
		userId: v.string(),
		loanId: v.id("loans"),

		// Payment Details
		paymentDate: v.string(), // When payment was made (ISO)
		// Deprecated, informational only: the schedule derives the due date a
		// payment covers. Kept for existing documents.
		scheduledDate: v.optional(v.string()),

		amount: v.number(), // Total payment amount
		principalPortion: v.number(), // Amount applied to principal
		interestPortion: v.number(), // Amount applied to interest
		feesPortion: v.optional(v.number()), // Any fees included

		// Payment Type: scheduled (regular), additional_principal (extra
		// principal added to a payment), prepayment (one-time unscheduled),
		// final (payoff), partial (less than scheduled), late
		paymentType: loanPaymentTypeValidator,

		// Deprecated, informational only: no longer written or read. The
		// schedule derives balances from the recorded payments.
		balanceAfterPayment: v.optional(v.number()),

		// Notes
		notes: v.optional(v.string()),

		// Metadata
		createdAt: v.number(),
	})
		.index("by_loan", ["loanId"])
		.index("by_user", ["userId"])
		.index("by_date", ["userId", "paymentDate"]),

	loanScenarios: defineTable({
		userId: v.string(),
		loanId: v.id("loans"),

		name: v.string(), // Scenario name
		description: v.optional(v.string()),

		// Scenario Configuration
		// Extra principal paid with the regular payments (per payment period),
		// each between optional first/last due dates (YYYY-MM-DD, inclusive).
		// Read through resolveRecurringExtras, which maps the legacy fields.
		recurringExtras: v.optional(
			v.array(
				v.object({
					amount: v.number(),
					from: v.optional(v.string()),
					until: v.optional(v.string()),
				}),
			),
		),
		// Legacy single extra (a scenario saved before recurringExtras): read
		// as a one-entry recurringExtras, cleared when the extras are saved
		extraPerPeriod: v.optional(v.number()),
		// First due date the extra applies to (YYYY-MM-DD); from now when unset
		extraPerPeriodFrom: v.optional(v.string()),
		prepaymentEffect: v.optional(prepaymentEffectValidator),
		// Deprecated: misnamed, it always held the extra per period. Read as a
		// fallback for extraPerPeriod; backfilled by
		// migrations:backfillLoanScenarioExtraPerPeriod.
		extraMonthlyPayment: v.optional(v.number()),
		oneTimePrepayments: v.optional(
			v.array(
				v.object({
					date: v.string(),
					amount: v.number(),
				}),
			),
		),
		newInterestRate: v.optional(v.number()), // For refinancing scenarios

		// Calculated Results (cached)
		projectedEndDate: v.optional(v.string()),
		totalInterestSaved: v.optional(v.number()),
		monthsSaved: v.optional(v.number()),

		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_loan", ["loanId"])
		.index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// USER SETTINGS
	// ═══════════════════════════════════════════════════════════════

	userSettings: defineTable({
		userId: v.string(),
		displayName: v.optional(v.string()),
		birthDate: v.optional(v.string()), // ISO date (YYYY-MM-DD); current age is derived from this
		defaultCurrency: v.string(),
		language: v.optional(v.string()), // "en" or "de"
		theme: v.union(v.literal("light"), v.literal("dark"), v.literal("system")),
		dashboardLayout: v.optional(v.any()),
		// The benchmark the performance charts and the PME compare with
		// (services/portfolio/benchmark.ts BENCHMARK_CHOICES, ENG-379);
		// absent = DEFAULT_BENCHMARK
		benchmark: v.optional(v.string()),
		// Investment thresholds (ENG-402, services/settings/investmentSettings.ts):
		// only the values the user changed from the defaults
		investments: v.optional(investmentSettingsValidator),
		createdAt: v.number(),
		updatedAt: v.number(),
	}).index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// ONBOARDING PROGRESS
	// ═══════════════════════════════════════════════════════════════

	onboardingProgress: defineTable({
		userId: v.string(),
		currentStep: v.number(), // 1-6
		completedSteps: v.array(v.number()), // [1, 2, 3]
		skippedSteps: v.array(v.number()), // [3, 4]
		profileCompleted: v.boolean(),
		bankingConnected: v.boolean(),
		brokersConnected: v.boolean(),
		cryptoConnected: v.boolean(),
		onboardingCompleted: v.boolean(),
		completedAt: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number(),
	}).index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// RETIREMENT PLANNER ("Rentenplaner")
	// ═══════════════════════════════════════════════════════════════

	// One active plan per user. Computation lives in
	// services/finance/retirementService.ts (pure, unit-tested) and is composed
	// client-side from this plan + the dashboard net worth
	// (useRetirementFundingBase / usePortfolioOverview).
	retirementPlans: defineTable({
		userId: v.string(),

		// Wizard state
		currentStep: v.number(),
		status: v.union(v.literal("draft"), v.literal("active")),

		// Personal
		birthDate: v.optional(v.string()), // ISO date, preferred over currentAge
		currentAge: v.number(),
		retirementAge: v.number(),

		// The currency of every amount typed into the plan (expenses,
		// pensions, property equity, mortgage repayment), a DISPLAY_CURRENCIES
		// code; absent = EUR (plans saved before display currencies). Saving
		// in another currency rebases the amounts (retirementCurrency.ts).
		currency: v.optional(v.string()),

		// Lifestyle
		monthlyExpensesToday: v.number(), // plan currency, "today's money"

		// Housing / real estate
		ownsPrimaryResidence: v.boolean(),
		// DEPRECATED: write-only copy of ownsPrimaryResidence, never read. No
		// longer written; kept optional for existing documents.
		primaryResidenceExcluded: v.optional(v.boolean()),
		// The tracked loan on the home the user lives in: taken out of the
		// funding base, its repayments are a pre-retirement expense.
		primaryResidenceLoanId: v.optional(v.id("loans")),
		// Or a linked bank (Plaid) mortgage account instead of a tracked loan,
		// with its optional annual rate and monthly repayment (plan currency)
		// to project the balance at retirement; without them the full balance
		// counts as owed then.
		primaryResidenceAccountId: v.optional(v.id("plaidAccounts")),
		primaryResidenceMortgageRate: v.optional(v.number()),
		primaryResidenceMortgagePayment: v.optional(v.number()),
		// Sellable property equity the user wants to count toward funding.
		fundableRealEstateEquity: v.optional(v.number()),
		// Growth treatment per funding category id (absent = service defaults).
		fundingTreatments: v.optional(
			v.record(v.string(), retirementFundingTreatmentValidator),
		),

		// Pension income (flexible list of monthly sources)
		pensionSources: v.array(retirementPensionSourceValidator),
		// Flat tax + health-insurance rate on gross pensions (absent = default).
		pensionDeductionRate: v.optional(v.number()),
		// Tax on withdrawals (absent = 0, i.e. a pre-tax target).
		withdrawalTaxRate: v.optional(v.number()),
		// Monthly saving rises with inflation (absent = flat nominal amount).
		indexContributions: v.optional(v.boolean()),

		// Assumptions (defaults applied on create)
		inflationRate: v.number(), // default 0.02
		withdrawalRate: v.number(), // default 0.04
		optimisticReturn: v.number(), // default 0.0718 (doubles every ~10y)
		conservativeReturn: v.number(), // default 0.05

		createdAt: v.number(),
		updatedAt: v.number(),
	}).index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// VAULT (Precious Metals)
	// ═══════════════════════════════════════════════════════════════

	// Metal catalog - predefined coins/bars with default premiums
	metalCatalog: defineTable({
		name: v.string(), // "Krugerrand 1 oz"
		metalType: v.union(
			v.literal("gold"),
			v.literal("silver"),
			v.literal("platinum"),
			v.literal("palladium"),
		),
		category: v.union(v.literal("coin"), v.literal("bar")),
		purity: v.number(), // 999.9, 916.7, etc.
		weightGrams: v.number(), // Total weight
		fineWeightGrams: v.number(), // Pure metal content
		fineWeightOz: v.number(), // Pure metal in troy ounces
		defaultBuyPremium: v.optional(v.number()), // 0.03 = 3% premium when buying (adds to spot price)
		defaultSellPremium: v.optional(v.number()), // -0.02 = 2% below spot when selling (negative = below spot)
		defaultPremium: v.optional(v.number()), // DEPRECATED - kept for migration
		country: v.optional(v.string()), // "South Africa"
		mint: v.optional(v.string()), // "South African Mint"
		year: v.optional(v.string()), // "various" or specific year
		diameter: v.optional(v.number()), // mm
		thickness: v.optional(v.number()), // mm
		imageUrl: v.optional(v.string()),
		isPopular: v.boolean(),
	})
		.index("by_metal", ["metalType"])
		.index("by_category", ["category"])
		.index("by_metal_category", ["metalType", "category"])
		.index("by_popular", ["isPopular"]),

	// User's vault items
	vaultItems: defineTable({
		userId: v.string(),

		// Item identification
		catalogItemId: v.optional(v.id("metalCatalog")), // If from catalog
		customName: v.optional(v.string()), // If custom item

		// Metal details
		metalType: v.union(
			v.literal("gold"),
			v.literal("silver"),
			v.literal("platinum"),
			v.literal("palladium"),
		),
		category: v.union(
			v.literal("coin"),
			v.literal("bar"),
			v.literal("jewelry"),
			v.literal("scrap"),
		),
		purity: v.number(), // Fineness (e.g., 999.9, 916.7)
		weightGrams: v.number(), // Total weight in grams
		fineWeightGrams: v.number(), // Pure metal weight in grams

		// Holdings. quantity and purchasePricePerUnit are cached projections
		// of the vaultTransactions ledger (services/finance/metalsLedger.ts):
		// quantity held and average cost in EUR, written by the mutation
		// that changes the ledger.
		quantity: v.number(),
		buyPremium: v.optional(v.number()), // Premium applied when buying (e.g., 0.03 = 3% above spot)
		sellPremium: v.optional(v.number()), // Premium/discount when selling (e.g., -0.02 = 2% below spot)
		premium: v.optional(v.number()), // DEPRECATED - kept for migration

		// Purchase info (supports backdated entries)
		purchasePricePerUnit: v.optional(v.number()),
		purchaseDate: v.optional(v.string()), // ISO date string
		purchaseCurrency: v.optional(v.string()), // "EUR" | "USD" | "CHF"

		// Storage & notes
		storageLocation: v.optional(v.string()),
		notes: v.optional(v.string()),

		// Images (Phase 6 - future)
		itemImageUrl: v.optional(v.string()),
		invoiceImageUrl: v.optional(v.string()),

		// Metadata
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_metal", ["userId", "metalType"])
		.index("by_user_category", ["userId", "category"]),

	// Transaction history - allows backdated entries
	vaultTransactions: defineTable({
		userId: v.string(),
		vaultItemId: v.id("vaultItems"),

		transactionType: v.union(
			v.literal("buy"),
			v.literal("sell"),
			v.literal("gift_received"),
			v.literal("gift_given"),
		),
		quantity: v.number(), // always > 0; the type gives the direction
		// Absent only on an opening balance whose cost is unknown
		pricePerUnit: v.optional(v.number()),
		currency: v.string(), // "EUR" | "USD" | "CHF"
		// EUR per unit at the rate of the transaction date, written with the
		// row (vault.ts basePricePerUnit) so ledger replays are deterministic.
		// Absent on older rows and when the price is unknown.
		pricePerUnitBase: v.optional(v.number()),
		// ISO date string - can be any past date. Absent only on an opening
		// balance whose date is unknown: held before any range (D3)
		transactionDate: v.optional(v.string()),
		// The item's opening balance (written with the item, or backfilled by
		// migrations.backfillVaultLedger). Absent on older documents, where
		// the opening is the one noted "Initial purchase".
		isOpening: v.optional(v.boolean()),

		// Spot price at transaction time (for accurate P/L calculation)
		spotPriceAtTransaction: v.optional(v.number()),

		notes: v.optional(v.string()),
		invoiceImageUrl: v.optional(v.string()),

		// Metadata
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_item", ["vaultItemId"])
		.index("by_date", ["userId", "transactionDate"]),

	// ═══════════════════════════════════════════════════════════════
	// WORLD BANK INDICATORS (for World Map search)
	// ═══════════════════════════════════════════════════════════════

	// All World Bank indicators (synced weekly)
	worldBankIndicators: defineTable({
		code: v.string(), // e.g., "NY.GDP.MKTP.CD"
		name: v.string(), // e.g., "GDP (current US$)"
		description: v.optional(v.string()), // sourceNote from API
		sourceId: v.optional(v.string()), // World Bank source ID (e.g., "2" for WDI)
		sourceName: v.optional(v.string()), // e.g., "World Development Indicators"
		topics: v.optional(v.array(v.string())), // Topic names

		// Search optimization - lowercase versions for efficient searching
		nameLower: v.string(), // Lowercase name for search
		codeLower: v.string(), // Lowercase code for search

		// Whether the map can show it, from worldbank:checkDueIndicators asking
		// the World Bank for each indicator's data (services/worldbank/series.ts
		// stateAfterCheck). Undefined until the first check settles; search
		// hides "unusable" (archived codes, no country-year data, too few
		// countries, repeated failures).
		availability: v.optional(
			v.union(v.literal("usable"), v.literal("unusable")),
		),
		countryCount: v.optional(v.number()), // Real countries with data
		latestYear: v.optional(v.number()), // Latest well-covered year
		timeoutCount: v.number(), // Consecutive failed checks (timeouts, upstream errors)
		lastTestedAt: v.optional(v.number()), // Last check (or user-requested check)
		nextCheckAt: v.optional(v.number()), // Due for a check; undefined = never checked
		// Deprecated, no longer written or read: the old timeout badge state
		status: v.optional(
			v.union(v.literal("ok"), v.literal("warning"), v.literal("error")),
		),

		// Metadata
		syncedAt: v.number(), // When this indicator was last synced from World Bank
	})
		.index("by_code", ["code"])
		.index("by_next_check", ["nextCheckAt"])
		.index("by_name_lower", ["nameLower"])
		.index("by_code_lower", ["codeLower"])
		.searchIndex("search_indicators", {
			searchField: "nameLower",
			filterFields: ["sourceId"],
		}),

	// Sync metadata - tracks when indicators were last synced
	worldBankSyncStatus: defineTable({
		lastFullSync: v.number(), // Timestamp of last complete sync
		indicatorCount: v.number(), // Total indicators synced
		syncDurationMs: v.number(), // How long the sync took
		status: v.union(
			v.literal("success"),
			v.literal("partial"), // Some pages failed
			v.literal("failed"),
		),
		errorMessage: v.optional(v.string()),
	}),

	// User's favorite World Bank indicators
	worldBankFavorites: defineTable({
		userId: v.string(), // Clerk user ID
		indicatorCode: v.string(), // World Bank indicator code (e.g., "NY.GDP.MKTP.CD")
		indicatorName: v.string(), // Display name at time of favoriting
		indicatorDescription: v.optional(v.string()),
		addedAt: v.number(), // Timestamp when favorited
	})
		.index("by_user", ["userId"])
		.index("by_user_indicator", ["userId", "indicatorCode"]),

	// ═══════════════════════════════════════════════════════════════
	// BITPANDA (mixed-asset: crypto, metals, commodities, stocks, fiat)
	// ═══════════════════════════════════════════════════════════════
	// Unlike the OAuth aggregators, Bitpanda uses a per-user read-only API
	// key (no SDK, no token refresh). One connection ≈ one API key ≈ the
	// user's whole Bitpanda account; holdings span multiple categories and
	// are routed by the classification engine.

	bitpandaConnections: defineTable({
		userId: v.string(), // Clerk user ID
		apiKey: v.string(), // Encrypted read-only Bitpanda API key (AES-256-GCM)
		label: v.optional(v.string()), // Optional user-provided name
		// needs_reauth: the key was rejected (401/403); transient_error: a
		// timeout, rate limit or 5xx, retried by the next sync; error: any
		// other failure (services/security/connectionStatus.ts)
		status: v.union(
			v.literal("active"),
			v.literal("error"),
			v.literal("needs_reauth"),
			v.literal("transient_error"),
			v.literal("syncing"),
			v.literal("disconnected"),
		),
		errorMessage: v.optional(v.string()),
		lastSyncAt: v.optional(v.number()),
		// Last full (not windowed) transaction sync; a sync re-reads the
		// whole history when this is absent or old (actions/bitpanda.ts)
		transactionsFullSyncAt: v.optional(v.number()),
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_status", ["userId", "status"]),

	// Bitpanda holdings (one row per asset with a non-zero balance)
	bitpandaHoldings: defineTable({
		userId: v.string(), // Clerk user ID
		connectionId: v.id("bitpandaConnections"), // Reference to connection

		// Asset identification
		assetType: v.string(), // Normalized: crypto | metal | commodity | stock | etf | index | fiat
		symbol: v.string(), // "BTC", "XAU", "TSLA", "EUR"
		name: v.optional(v.string()),

		// Holdings (valued in EUR)
		quantity: v.number(),
		currentPrice: v.optional(v.number()), // EUR price per unit
		marketValue: v.optional(v.number()), // EUR value
		currency: v.string(), // "EUR"
		// live: this sync's ticker price; stale: an earlier sync's price kept
		// when the ticker had none; missing: never priced (value unset)
		// (services/bitpanda/holdingPrice.ts). Unset on rows synced before it.
		priceStatus: v.optional(
			v.union(v.literal("live"), v.literal("stale"), v.literal("missing")),
		),
		priceAsOf: v.optional(v.number()), // when currentPrice was priced (ms)

		// Classification fields
		investmentCategory: v.optional(v.string()),
		investmentSubcategory: v.optional(v.string()),
		classificationSource: v.optional(v.string()),
		classificationRule: v.optional(v.string()),
		userCategoryOverride: v.optional(v.string()),
		userSubcategoryOverride: v.optional(v.string()),

		// Currency conversion fields
		valueInBaseCurrency: v.optional(v.number()),
		exchangeRateUsed: v.optional(v.number()),
		exchangeRateTimestamp: v.optional(v.number()),
		baseCurrency: v.optional(v.string()),

		lastSyncAt: v.optional(v.number()),
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_connection", ["connectionId"])
		.index("by_symbol", ["userId", "symbol"])
		.index("by_category", ["userId", "investmentCategory"])
		.index("by_subcategory", [
			"userId",
			"investmentCategory",
			"investmentSubcategory",
		]),

	// Bitpanda transactions (trades + crypto/fiat/commodity transactions)
	bitpandaTransactions: defineTable({
		userId: v.string(), // Clerk user ID
		connectionId: v.id("bitpandaConnections"), // Reference to connection
		bitpandaTransactionId: v.string(), // Bitpanda's transaction/trade ID

		type: v.string(), // buy | sell | deposit | withdrawal | transfer | reward | other
		symbol: v.string(),
		assetType: v.optional(v.string()), // crypto | metal | commodity | stock | fiat | unknown
		quantity: v.number(),
		price: v.optional(v.number()), // Price per unit
		amount: v.number(), // Total fiat amount
		currency: v.string(),
		fees: v.optional(v.number()),
		transactionDate: v.string(), // ISO 8601
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_connection", ["connectionId"])
		.index("by_connection_date", ["connectionId", "transactionDate"])
		.index("by_date", ["userId", "transactionDate"])
		.index("by_bitpanda_id", ["bitpandaTransactionId"]),

	// ═══════════════════════════════════════════════════════════════
	// PORTFOLIO SNAPSHOTS
	// ═══════════════════════════════════════════════════════════════
	// Stores portfolio value snapshots taken after each sync operation
	// Used for historical performance tracking

	portfolioSnapshots: defineTable({
		userId: v.string(), // Clerk user ID
		timestamp: v.number(), // Unix timestamp in milliseconds
		date: v.string(), // ISO date string (YYYY-MM-DD) for easier querying

		// Total portfolio values
		totalAssets: v.number(), // Sum of all asset values
		totalLiabilities: v.number(), // Sum of all liabilities
		netWorth: v.number(), // totalAssets - totalLiabilities
		totalCostBasis: v.optional(v.number()), // Total cost basis if available
		// Value of the holdings totalCostBasis covers (absent on snapshots
		// written before it existed; readers fall back to totalAssets)
		totalCoveredValue: v.optional(v.number()),

		// Breakdown by category (for detailed analysis)
		categoryBreakdown: v.optional(
			v.array(
				v.object({
					category: v.string(), // "equities", "cash", "commodities", etc.
					value: v.number(),
					costBasis: v.optional(v.number()),
					// Value of the holdings costBasis covers (absent on old
					// snapshots; readers fall back to value)
					coveredValue: v.optional(v.number()),
					// Value per source (services/portfolio/aggregate.ts
					// HoldingSource), e.g. vault vs bitpanda metals in
					// commodities; absent on old snapshots
					sources: v.optional(
						v.array(
							v.object({
								source: v.string(),
								value: v.number(),
								// Holdings of a flow-adjusted category, for the
								// next day's flows (aggregate.ts
								// SnapshotHoldingEntry); kept on the two newest
								// rows only, never returned by getSnapshots
								holdings: v.optional(
									v.array(
										v.object({
											key: v.string(), // identity across syncs
											// Its subcategory, for the next day's
											// per-subcategory flows; absent on old rows
											subcategory: v.optional(v.string()),
											value: v.number(),
											cost: v.optional(v.number()), // base currency
											costNative: v.optional(v.number()), // in `currency`
											currency: v.optional(v.string()),
											// Net contributed capital (private
											// equity's calls less distributions,
											// base currency, ENG-406)
											contributed: v.optional(v.number()),
										}),
									),
								),
								// Cost of the source's holdings that have one,
								// and the value it covers (0 when none has);
								// absent on older rows (aggregate.ts
								// SnapshotSourceEntry)
								costBasis: v.optional(v.number()),
								coveredValue: v.optional(v.number()),
								// External flow into the source since the
								// previous day's snapshot
								netFlow: v.optional(v.number()),
								netFlowEstimated: v.optional(v.boolean()),
							}),
						),
					),
					// Value, cost and flow per subcategory, for the
					// subcategory pages' history (aggregate.ts
					// SnapshotSubcategoryEntry, ENG-348); absent on old rows
					subcategories: v.optional(
						v.array(
							v.object({
								subcategory: v.string(),
								value: v.number(),
								costBasis: v.optional(v.number()),
								coveredValue: v.optional(v.number()),
								netFlow: v.optional(v.number()),
								netFlowEstimated: v.optional(v.boolean()),
							}),
						),
					),
					// External flow into the category since the previous
					// day's snapshot (aggregate.ts categoryFlowFromHoldings);
					// absent on rows that could not be compared with the
					// previous one, which readers estimate
					netFlow: v.optional(v.number()),
					// Part of netFlow is assumed (holdings without cost basis)
					netFlowEstimated: v.optional(v.boolean()),
				}),
			),
		),

		// Sync source that last wrote this snapshot (one row per user per
		// day, upserted; older days may hold several intraday rows)
		source: v.string(), // "plaid", "snaptrade", "loan", "vault", "manualAsset", "scheduled-daily", ...
		// true when a provider sync before the snapshot failed, so that
		// provider's holdings are from its last successful sync
		partial: v.optional(v.boolean()),
		// Data freshness: oldest provider sync / spot price behind the values
		asOf: v.optional(v.number()),
	})
		.index("by_user", ["userId"])
		.index("by_user_date", ["userId", "date"])
		.index("by_user_timestamp", ["userId", "timestamp"]),

	// ═══════════════════════════════════════════════════════════════
	// METAL SPOT PRICES
	// ═══════════════════════════════════════════════════════════════
	// Latest EUR spot price per troy ounce, one row per metal, written by the
	// minutely gold.de ingest (convex/metalPrices.ts) so server-side net worth
	// (lib/netWorth.ts) can value vault items at market like the dashboard.

	metalSpotPrices: defineTable({
		metalType: v.union(
			v.literal("gold"),
			v.literal("silver"),
			v.literal("platinum"),
			v.literal("palladium"),
		),
		eurPerOunce: v.number(),
		sourceTimestamp: v.number(), // When the price was observed upstream
		fetchedAt: v.number(),
	}).index("by_metal", ["metalType"]),

	// Latest provider price per asset (ENG-239), no user data: Bitpanda's
	// public ticker (EUR, by ticker symbol) and SnapTrade quotes (by
	// universal symbol id, in the listing's currency). Written by the
	// refresh crons (convex/assetPrices.ts), which re-price the holdings the
	// PRICE_FEEDS seam assigns to them (services/performance/config.ts).
	assetPrices: defineTable({
		// yahoo: the price of an ISIN a bank depot holds (symbol = ISIN,
		// ticker = the Yahoo listing chosen, actions/securityPrices.ts), or
		// of a Bitpanda ETF off Bitpanda's ticker (symbol = ticker = its
		// Xetra listing `<SYMBOL>.DE`, services/bitpanda/securityListing.ts)
		provider: v.union(
			v.literal("bitpanda"),
			v.literal("snaptrade"),
			v.literal("yahoo"),
		),
		symbol: v.string(),
		ticker: v.optional(v.string()), // SnapTrade: the ticker of the id
		quoteType: v.optional(v.string()), // yahoo: MUTUALFUND, ETF or EQUITY
		name: v.optional(v.string()), // yahoo Bitpanda listings: the fund's name
		price: v.number(),
		currency: v.string(),
		fetchedAt: v.number(),
	}).index("by_provider_symbol", ["provider", "symbol"]),

	// Daily closes of the benchmark ETFs (ENG-379,
	// services/portfolio/benchmark.ts BENCHMARKS), no user data: Yahoo's
	// (adjusted) close per exchange day, in the listing's currency. Five
	// years backfilled on the first run, then refreshed by the daily sync
	// (convex/benchmarks.ts).
	benchmarkPrices: defineTable({
		symbol: v.string(), // Yahoo symbol, e.g. "EUNL.DE"
		date: v.string(), // exchange day, YYYY-MM-DD
		close: v.number(),
		fetchedAt: v.number(),
	}).index("by_symbol_date", ["symbol", "date"]),

	// What Yahoo says about each held ETF, fund and stock (ENG-351), no user
	// data: TER, accumulating/distributing, NAV, fund family, a stock's
	// sector, a fund's top-10 holdings and sector weights. Keyed by the
	// security's ISIN when its holding has one, else by the provider's
	// ticker (services/pricing/yahooFundMetadata.ts securityMetadataKey);
	// `symbol` is the Yahoo listing it was read from. Written weekly and
	// after a sync by actions/securityMetadata.ts; a failed read keeps the
	// last row.
	securityMetadata: defineTable({
		key: v.string(),
		symbol: v.string(),
		isin: v.optional(v.string()),
		...securityMetadataFields,
		source: v.literal("yahoo"),
		fetchedAt: v.number(),
	}).index("by_key", ["key"]),

	// ═══════════════════════════════════════════════════════════════
	// METAL PRICE HISTORY
	// ═══════════════════════════════════════════════════════════════
	// Minutely gold.de snapshots (all four metals in EUR/USD/CHF, the extra
	// gold gram/kilo/purity columns, the EUR/USD and EUR/CHF rates), recorded
	// by convex/metalPrices.ts. Ticks are the raw minutes; each UTC day is
	// archived to object storage (convex/actions/metalPriceArchive.ts, logged
	// in metalPriceArchive) and only then pruned after TICK_RETENTION_MS
	// (services/finance/metalPriceFeed.ts). Closes are the last snapshot of
	// every UTC hour and day, kept forever; every chart reads them.

	metalPriceTicks: defineTable(metalPriceSnapshotFields).index(
		"by_timestamp",
		["timestamp"],
	),

	metalPriceCloses: defineTable({
		resolution: closeResolutionValidator,
		bucketStart: v.number(), // UTC hour/day start (ms)
		...metalPriceCoreFields, // timestamp = the last minute in the bucket
	}).index("by_resolution_bucket", ["resolution", "bucketStart"]),

	// One row per UTC day whose ticks are in the object-storage archive.
	metalPriceArchive: defineTable({
		day: v.string(), // UTC day, YYYY-MM-DD
		key: v.string(), // Object key of the gzipped JSON-lines file
		rows: v.number(),
		bytes: v.number(), // Compressed size
		sha256: v.string(), // Of the compressed file
		archivedAt: v.number(),
	}).index("by_day", ["day"]),

	// ═══════════════════════════════════════════════════════════════
	// FX RATES
	// ═══════════════════════════════════════════════════════════════
	// Daily EUR-base exchange rates, one row per (date, currency), merged
	// from the metal price day closes (USD, CHF) and the ECB by
	// convex/fxRates.ts. The
	// single rate source for base-currency conversion
	// (services/finance/currency.ts).

	fxRates: defineTable({
		date: v.string(), // UTC day, YYYY-MM-DD
		currency: v.string(), // ISO 4217 code, e.g. "USD"
		unitsPerEur: v.number(), // Units of the currency per 1 EUR
		fetchedAt: v.number(),
	})
		.index("by_currency_date", ["currency", "date"])
		.index("by_date", ["date"]),

	// ═══════════════════════════════════════════════════════════════
	// JOB HEARTBEATS
	// ═══════════════════════════════════════════════════════════════
	// When a scheduled job last finished successfully, one row per job,
	// written by the job (convex/health.ts recordJobSuccess) and read by
	// GET /health/deep (services/health/freshness.ts). No user data.

	jobHeartbeats: defineTable({
		job: v.union(v.literal("fx-refresh"), v.literal("provider-sync")),
		lastSuccessAt: v.number(),
	}).index("by_job", ["job"]),

	// ═══════════════════════════════════════════════════════════════
	// SYNC RUNS
	// ═══════════════════════════════════════════════════════════════
	// One row per provider sync of one user's item, connection or account
	// set, scheduled or manual (convex/lib/syncRuns.ts withSyncRun). Inserted
	// as running, patched when the sync ends; errorCode is a short machine
	// code (services/health/syncRuns.ts syncErrorCode), never a message.
	// Pruned after 90 days; summarized for the daily digest
	// (GET /health/sync-digest).

	syncRuns: defineTable({
		provider: syncProviderValidator,
		userId: v.string(),
		trigger: syncTriggerValidator,
		startedAt: v.number(),
		endedAt: v.optional(v.number()),
		status: syncRunStatusValidator,
		errorCode: v.optional(v.string()),
	})
		.index("by_startedAt", ["startedAt"])
		// Account export and deletion (convex/account.ts) page by user
		.index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// API KEYS
	// ═══════════════════════════════════════════════════════════════
	// User-scoped keys for the public REST API (convex/http.ts).
	// Only the SHA-256 hash of a key is stored; the plaintext is shown once.

	// ═══════════════════════════════════════════════════════════════
	// SYNC TARGETS
	// ═══════════════════════════════════════════════════════════════
	// One row per user with anything the daily sync covers (a provider
	// connection, a vault item or a loan), so the cron discovers users
	// with an indexed page read instead of scanning every source table
	// (lib/syncTargets.ts). Rows are added when such data is created and
	// pruned by the cron once a user has none left.

	syncTargets: defineTable({
		userId: v.string(),
		createdAt: v.number(),
	}).index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// PLAN GRANTS (ENG-199)
	// ═══════════════════════════════════════════════════════════════
	// Pro without a Stripe subscription: the grandfathered first users
	// (migrations:grantProToExistingUsers) and complimentary accounts.
	// Paid plans live in the Stripe component's tables (convex/billing.ts);
	// services/billing/plans.ts resolvePlan combines the two.

	planGrants: defineTable({
		userId: v.string(),
		plan: v.literal("pro"),
		reason: v.union(v.literal("grandfathered"), v.literal("complimentary")),
		grantedAt: v.number(),
		expiresAt: v.optional(v.number()), // epoch ms; absent = no end
	}).index("by_user", ["userId"]),

	// ═══════════════════════════════════════════════════════════════
	// NOTIFICATIONS (ENG-207)
	// ═══════════════════════════════════════════════════════════════
	// The notification centre (convex/notifications.ts). A row holds message
	// keys of the `notifications` namespace plus params, never rendered
	// text, so it shows in the viewer's language. Written by
	// lib/notifications.ts notify (preferences and dedupe checked there);
	// pruned after 90 days (services/notifications/notifications.ts).

	notifications: defineTable({
		userId: v.string(),
		type: notificationTypeValidator,
		titleKey: v.string(), // e.g. "messages.syncFailed.title"
		bodyKey: v.string(),
		params: v.optional(v.record(v.string(), v.union(v.string(), v.number()))),
		link: v.optional(v.string()), // in-app route
		// Same key for the same event (a connection's failed sync per day)
		dedupeKey: v.optional(v.string()),
		// false: the user switched the type off in the app and only gets the
		// email; the row stays so the dedupe still holds
		inApp: v.boolean(),
		createdAt: v.number(),
		readAt: v.optional(v.number()),
		emailedAt: v.optional(v.number()),
	})
		.index("by_user", ["userId"])
		.index("by_user_inApp_created", ["userId", "inApp", "createdAt"])
		.index("by_user_inApp_read", ["userId", "inApp", "readAt"])
		.index("by_user_dedupe", ["userId", "dedupeKey"])
		.index("by_created", ["createdAt"]),

	// Per user and type: in-app on/off, email on/off. No row = the default
	// (in the app, no email; services/notifications DEFAULT_PREFERENCE).
	notificationPreferences: defineTable({
		userId: v.string(),
		type: notificationTypeValidator,
		inApp: v.boolean(),
		email: v.boolean(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_type", ["userId", "type"]),

	apiKeys: defineTable({
		userId: v.string(), // Clerk user ID that owns the key
		name: v.string(), // User-chosen label
		keyHash: v.string(), // Hex SHA-256 of the full key
		keyPrefix: v.string(), // Non-secret display prefix, e.g. "fis_AbC123"
		scopes: v.array(v.literal("networth:read")),
		createdAt: v.number(),
		expiresAt: v.optional(v.number()),
		revokedAt: v.optional(v.number()),
		lastUsedAt: v.optional(v.number()),
		// Fixed-window rate limiter state
		rateWindowStart: v.optional(v.number()),
		rateWindowCount: v.optional(v.number()),
	})
		.index("by_user", ["userId"])
		.index("by_key_hash", ["keyHash"]),

	// ─── Teams (ENG-197, docs/adr/0002-teams.md) ─────────────────
	// Data stays owned by each user; a team lets members read the aggregate
	// of the members who share (teamMembers.sharing), never write.

	teams: defineTable({
		userId: v.string(), // Clerk user ID of the current owner
		name: v.string(),
		createdAt: v.number(),
		updatedAt: v.number(),
	}).index("by_user", ["userId"]),

	teamMembers: defineTable({
		teamId: v.id("teams"),
		userId: v.string(), // Clerk user ID of the member
		role: v.union(v.literal("owner"), v.literal("admin"), v.literal("member")),
		// The name other members see (identity at join time); null = generic label
		displayName: v.union(v.string(), v.null()),
		// Opt-in: this member's data counts in the team aggregate
		sharing: v.boolean(),
		joinedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_team", ["teamId"])
		.index("by_team_user", ["teamId", "userId"]),

	teamInvites: defineTable({
		teamId: v.id("teams"),
		userId: v.string(), // Clerk user ID of the member who created the invite
		tokenHash: v.string(), // Hex SHA-256 of the invite token (services/teams/teams.ts)
		role: v.union(v.literal("admin"), v.literal("member")),
		createdAt: v.number(),
		expiresAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_team", ["teamId"])
		.index("by_token_hash", ["tokenHash"]),

	// ═══════════════════════════════════════════════════════════════
	// CONTRACTS (docs/contracts.md)
	// ═══════════════════════════════════════════════════════════════
	// Transaction-derived recurring contracts (expenses + recurring income),
	// detected locally via services/contracts/ with 3-layer HITL override
	// separation so user decisions survive every re-detection run.

	contracts: defineTable({
		userId: v.string(),
		source: contractSourceValidator, // "detected" | "manual"
		direction: contractDirectionValidator, // "expense" | "income"
		merchantKey: v.string(),
		displayName: v.string(),
		category: contractCategoryValidator,
		cadence: contractCadenceValidator,
		anchorDay: v.optional(v.number()),
		amountModel: contractAmountModelValidator,
		expectedAmount: v.number(), // Positive major units in `currency`
		amountLow: v.optional(v.number()),
		amountHigh: v.optional(v.number()),
		previousAmount: v.optional(v.number()),
		priceChangedAt: v.optional(v.string()),
		currency: v.string(), // ISO 4217
		monthlyEquivalent: v.number(),
		annualEquivalent: v.number(),
		firstChargeDate: v.string(), // YYYY-MM-DD
		lastChargeDate: v.string(), // YYYY-MM-DD
		nextExpectedDate: v.optional(v.string()), // YYYY-MM-DD
		occurrenceCount: v.number(),
		lifecycleState: contractLifecycleStateValidator,
		confidence: v.number(),
		baseConfidence: v.optional(v.number()),
		learnedAdjustment: v.optional(v.number()),
		confidenceTier: contractConfidenceTierValidator,
		confidenceReasons: v.array(v.string()),
		userStatus: contractUserStatusValidator,
		overrides: v.optional(contractOverridesValidator),
		linkedLoanId: v.optional(v.id("loans")),
		sourceConnectionIds: v.array(v.string()),
		engineVersion: v.number(),
		createdAt: v.number(),
		updatedAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_status", ["userId", "userStatus"])
		.index("by_user_state", ["userId", "lifecycleState"])
		.index("by_user_merchant", ["userId", "merchantKey"]),

	contractTransactions: defineTable({
		userId: v.string(),
		contractId: v.id("contracts"),
		txnKey: v.string(), // "plaid:<id>" | "paypal:<id>"
		date: v.string(), // YYYY-MM-DD
		amount: v.number(), // Positive major units
		role: contractTxnRoleValidator,
		pinned: v.boolean(),
	})
		.index("by_user", ["userId"])
		.index("by_contract", ["contractId", "date"])
		.index("by_user_txn", ["userId", "txnKey"]),

	contractRules: defineTable({
		userId: v.string(),
		kind: contractRuleKindValidator,
		merchantKeys: v.array(v.string()),
		targetContractId: v.optional(v.id("contracts")),
		pinnedTxnKeys: v.optional(v.array(v.string())),
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_user_target", ["userId", "targetContractId"]),

	contractDetectionState: defineTable({
		userId: v.string(),
		engineVersion: v.number(),
		lastRunAt: v.number(),
		status: v.union(
			v.literal("idle"),
			v.literal("running"),
			v.literal("error"),
		),
		historyDays: v.optional(v.number()),
		detectedCount: v.optional(v.number()),
	}).index("by_user", ["userId"]),

	// Closed-loop learning & calibration telemetry (zero raw descriptors or amounts; GDPR-purged via by_user)
	contractFeedback: defineTable({
		userId: v.string(),
		contractId: v.id("contracts"),
		outcome: v.union(
			v.literal("confirm"),
			v.literal("dismiss"),
			v.literal("restore"),
			v.literal("merge"),
			v.literal("split"),
			v.literal("override"),
			v.literal("cancel"),
		),
		merchantKey: v.optional(v.string()),
		globalKey: v.optional(v.string()),
		direction: v.optional(contractDirectionValidator),
		category: v.optional(contractCategoryValidator),
		confidence: v.number(),
		baseConfidence: v.optional(v.number()),
		confidenceTier: contractConfidenceTierValidator,
		occurrenceCount: v.number(),
		cadence: contractCadenceValidator,
		amountModel: contractAmountModelValidator,
		reasons: v.array(v.string()),
		overrideCategory: v.optional(contractCategoryValidator),
		overrideCadence: v.optional(contractCadenceValidator),
		createdAt: v.number(),
	})
		.index("by_user", ["userId"])
		.index("by_global_key", ["globalKey"]),

	// Anonymized cross-user merchant priors (zero userId, zero PII, k >= 5 distinct users)
	merchantPriors: defineTable({
		globalKey: v.string(),
		direction: contractDirectionValidator,
		distinctUsers: v.number(),
		n: v.number(),
		confirm: v.number(),
		expected: v.number(),
		consensusCategory: v.optional(contractCategoryValidator),
		consensusCadence: v.optional(contractCadenceValidator),
		computedAt: v.number(),
	}).index("by_key", ["globalKey", "direction"]),

	// Global anonymized LLM merchant cache (zero userId, zero PII, zero amounts)
	merchantKnowledge: defineTable({
		normalizedKey: v.string(),
		canonicalName: v.string(),
		category: contractCategoryValidator,
		isLikelyContract: v.boolean(),
		typicalCadence: v.optional(contractCadenceValidator),
		confidence: v.number(),
		modelVersion: v.string(),
		updatedAt: v.number(),
	}).index("by_key", ["normalizedKey"]),
});
