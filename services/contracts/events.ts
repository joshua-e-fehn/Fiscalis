/**
 * Pure contract alert & cancellation-deadline calculation helpers.
 * Produces `NotificationContent` payloads for Fiscalis's in-app notification
 * system (`services/notifications/notifications.ts`).
 */

import { addDays, daysBetween, formatIsoDate, parseIsoDate } from "./calendar";
import type { NotificationContent } from "../notifications/notifications";

export interface CancellationDeadline {
  /** Last date to send notice (contractEndDate - noticePeriodDays), YYYY-MM-DD */
  deadlineIso: string;
  /** Signed days from `asOfIso` until `deadlineIso` (negative = already passed) */
  daysUntilDeadline: number;
}

/**
 * Compute the cancellation notice deadline (`contractEndDate - noticePeriodDays`).
 */
export function computeCancellationDeadline(
  contractEndDate: string | undefined,
  noticePeriodDays: number | undefined,
  asOfIso: string,
): CancellationDeadline | null {
  if (!contractEndDate || noticePeriodDays === undefined || noticePeriodDays < 0) {
    return null;
  }
  const endDate = parseIsoDate(contractEndDate);
  const asOf = parseIsoDate(asOfIso);
  if (!endDate || !asOf) return null;

  const deadline = addDays(endDate, -Math.round(noticePeriodDays));
  return {
    deadlineIso: formatIsoDate(deadline),
    daysUntilDeadline: daysBetween(asOf, deadline),
  };
}

/** Build a price-change notification (deduped per contract + priceChangedAt). */
export function contractPriceChangeNotification(params: {
  contractId: string;
  displayName: string;
  previousAmount: number;
  newAmount: number;
  currency: string;
  priceChangedAt: string;
}): NotificationContent {
  return {
    type: "contractAlert",
    message: "contractPriceChange",
    params: {
      name: params.displayName,
      previous: `${params.previousAmount.toFixed(2)} ${params.currency}`,
      current: `${params.newAmount.toFixed(2)} ${params.currency}`,
    },
    link: "/contracts",
    dedupeKey: `contract:price:${params.contractId}:${params.priceChangedAt}`,
  };
}

/** Build an overdue-charge notification (deduped per contract + expected date). */
export function contractOverdueNotification(params: {
  contractId: string;
  displayName: string;
  expectedDate: string;
}): NotificationContent {
  return {
    type: "contractAlert",
    message: "contractOverdue",
    params: {
      name: params.displayName,
      date: params.expectedDate,
    },
    link: "/contracts",
    dedupeKey: `contract:overdue:${params.contractId}:${params.expectedDate}`,
  };
}

/**
 * Build a Kündigungsfrist / cancellation-deadline reminder at the 14-day and
 * 3-day milestones before the deadline. Returns null outside those windows.
 */
export function contractCancellationDeadlineNotification(params: {
  contractId: string;
  displayName: string;
  contractEndDate: string;
  noticePeriodDays: number;
  asOfIso: string;
}): NotificationContent | null {
  const info = computeCancellationDeadline(
    params.contractEndDate,
    params.noticePeriodDays,
    params.asOfIso,
  );
  if (!info) return null;
  if (info.daysUntilDeadline < 0 || info.daysUntilDeadline > 14) return null;

  const milestone = info.daysUntilDeadline <= 3 ? "3d" : "14d";
  return {
    type: "contractAlert",
    message: "contractCancellationDeadline",
    params: {
      name: params.displayName,
      days: info.daysUntilDeadline,
      deadline: info.deadlineIso,
    },
    link: "/contracts",
    dedupeKey: `contract:deadline:${params.contractId}:${info.deadlineIso}:${milestone}`,
  };
}
