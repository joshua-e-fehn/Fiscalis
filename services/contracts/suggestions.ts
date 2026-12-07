/**
 * Pure 1-click UI suggestion helpers for Phase 2:
 *  - Merge suggestions (sequential descriptor/facilitator drift)
 *  - Loan-link suggestions (matching detected loan/mortgage debits to `/liabilities/loans`)
 *
 * Suggestions are ALWAYS surfaced for 1-click user confirmation (never silent auto-merge/link).
 */

import { daysBetween, parseIsoDate } from "./calendar";
import { cleanDescriptorText, jaroWinkler, tokenJaccard } from "./normalize";
import { cadenceNominalDays, type ContractCadence, type ContractDirection } from "./types";

export interface ContractSuggestionInput {
  id: string;
  direction: ContractDirection;
  displayName: string;
  merchantKey: string;
  cadence: ContractCadence;
  expectedAmount: number;
  currency: string;
  firstChargeDate: string;
  lastChargeDate: string;
  userStatus: string;
  lifecycleState: string;
  linkedLoanId?: string;
}

export interface MergeSuggestion {
  primaryId: string;
  secondaryId: string;
  primaryName: string;
  secondaryName: string;
  reason: "descriptor_drift" | "similar_merchant";
  score: number;
}

export interface LoanSuggestionInput {
  id: string;
  name: string;
  lender?: string;
  scheduledPayment?: number;
  currency: string;
  status: string;
}

export interface LoanLinkSuggestion {
  contractId: string;
  contractName: string;
  loanId: string;
  loanName: string;
  reason: "lender_and_amount" | "amount_match";
  score: number;
}

/**
 * Propose 1-click merges when two contracts have the same direction, currency,
 * and cadence, compatible amounts (within ±15%), and either:
 *  - sequential non-overlapping histories separated by ~1–2 cycles (descriptor drift), OR
 *  - strong normalized name similarity (Jaccard ≥ 0.6 or Jaro-Winkler ≥ 0.85).
 */
export function suggestContractMerges(
  contracts: ContractSuggestionInput[],
): MergeSuggestion[] {
  const active = contracts.filter((c) => c.userStatus !== "dismissed");
  const suggestions: MergeSuggestion[] = [];
  const seenPairs = new Set<string>();

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      if (a.direction !== b.direction) continue;
      if (a.currency !== b.currency) continue;
      if (a.cadence !== b.cadence) continue;

      const maxAmt = Math.max(a.expectedAmount, b.expectedAmount, 0.01);
      const relDiff = Math.abs(a.expectedAmount - b.expectedAmount) / maxAmt;
      if (relDiff > 0.15) continue;

      const tokA = cleanDescriptorText(a.displayName);
      const tokB = cleanDescriptorText(b.displayName);
      const jac = tokenJaccard(tokA, tokB);
      const jw = tokA && tokB ? jaroWinkler(tokA, tokB) : 0;
      const nameSim = Math.max(jac, jw);

      // Check sequential non-overlapping dates (one ended just before the other started)
      const [earlier, later] =
        a.lastChargeDate <= b.lastChargeDate ? [a, b] : [b, a];
      const dEnd = parseIsoDate(earlier.lastChargeDate);
      const dStart = parseIsoDate(later.firstChargeDate);
      const nominal = cadenceNominalDays(a.cadence);
      const gapDays = dEnd && dStart ? daysBetween(dEnd, dStart) : -999;
      const isSequential =
        gapDays >= Math.max(3, nominal * 0.5) && gapDays <= nominal * 2.5;

      let reason: MergeSuggestion["reason"] | null = null;
      let score = 0;
      if (isSequential && (relDiff <= 0.05 || nameSim >= 0.5)) {
        reason = "descriptor_drift";
        score = 0.75 + (1 - relDiff) * 0.15 + nameSim * 0.1;
      } else if (nameSim >= 0.85 && relDiff <= 0.1) {
        reason = "similar_merchant";
        score = 0.65 + nameSim * 0.25;
      }

      if (!reason) continue;
      const pairKey = [later.id, earlier.id].sort().join("|");
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      // Newer contract is primary (keeps latest merchantName/cadence)
      suggestions.push({
        primaryId: later.id,
        secondaryId: earlier.id,
        primaryName: later.displayName,
        secondaryName: earlier.displayName,
        reason,
        score: Number(Math.min(0.99, score).toFixed(3)),
      });
    }
  }

  return suggestions.sort((x, y) => y.score - x.score);
}

/**
 * Propose 1-click links between unlinked expense contracts and active `/liabilities/loans` records.
 */
export function suggestLoanLinks(
  contracts: ContractSuggestionInput[],
  loans: LoanSuggestionInput[],
): LoanLinkSuggestion[] {
  const activeLoans = loans.filter(
    (l) => l.status === "active" && l.scheduledPayment && l.scheduledPayment > 0,
  );
  if (activeLoans.length === 0) return [];

  const linkedLoanIds = new Set(
    contracts.map((c) => c.linkedLoanId).filter(Boolean),
  );
  const suggestions: LoanLinkSuggestion[] = [];

  for (const c of contracts) {
    if (c.direction !== "expense") continue;
    if (c.userStatus === "dismissed") continue;
    if (c.linkedLoanId) continue;

    const contractTok = cleanDescriptorText(c.displayName);
    let best: LoanLinkSuggestion | null = null;

    for (const loan of activeLoans) {
      if (linkedLoanIds.has(loan.id)) continue;
      if (loan.currency.toUpperCase() !== c.currency.toUpperCase()) continue;
      const sched = loan.scheduledPayment!;
      const relDiff = Math.abs(c.expectedAmount - sched) / Math.max(1, sched);
      if (relDiff > 0.05) continue;

      const loanTok = cleanDescriptorText(
        [loan.lender ?? "", loan.name].join(" "),
      );
      const nameSim = Math.max(
        tokenJaccard(contractTok, loanTok),
        contractTok && loanTok ? jaroWinkler(contractTok, loanTok) : 0,
      );

      const isLenderMatch = nameSim >= 0.45;
      // Require either lender similarity or tight amount match (<= 2%) on meaningful loan payment (>= 100)
      if (!isLenderMatch && !(relDiff <= 0.02 && sched >= 100)) continue;

      const score = Number(
        Math.min(0.99, 0.6 + (1 - relDiff * 10) * 0.2 + nameSim * 0.2).toFixed(3),
      );
      if (!best || score > best.score) {
        best = {
          contractId: c.id,
          contractName: c.displayName,
          loanId: loan.id,
          loanName: loan.name,
          reason: isLenderMatch ? "lender_and_amount" : "amount_match",
          score,
        };
      }
    }

    if (best) suggestions.push(best);
  }

  return suggestions.sort((a, b) => b.score - a.score);
}
