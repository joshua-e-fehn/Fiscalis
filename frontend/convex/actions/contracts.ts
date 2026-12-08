"use node";

/**
 * Optional cached LLM merchant enrichment for ambiguous/review contracts.
 *
 * Reuses Fiscalis's OpenAI-compatible chat-completions pattern (`goalsAi.ts`):
 *   CONTRACTS_LLM_BASE_URL (or GOALS_LLM_BASE_URL)
 *   CONTRACTS_LLM_API_KEY  (or GOALS_LLM_API_KEY)
 *   CONTRACTS_LLM_MODEL    (or GOALS_LLM_MODEL)
 *
 * Gracefully no-ops when unconfigured. Sends ONLY anonymized normalized
 * merchant keys (never user IDs, account numbers, amounts, or dates) and
 * caches results globally in `merchantKnowledge`.
 */

import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import { internal } from "../_generated/api";
import {
  buildMerchantEnrichmentMessages,
  parseMerchantEnrichmentResponse,
} from "../../../services/contracts/merchantEnrichment";
import { describeError } from "../../../services/security/providerError";

const TIMEOUT_MS = 45_000;
const MAX_KEYS_PER_BATCH = 10;

function getLlmConfig(): { baseUrl: string; apiKey: string; model: string } | null {
  const baseUrl = (
    process.env.CONTRACTS_LLM_BASE_URL ?? process.env.GOALS_LLM_BASE_URL
  )
    ?.replace(/\/+$/, "")
    .replace(/\/v1$/i, "");
  const apiKey =
    process.env.CONTRACTS_LLM_API_KEY ?? process.env.GOALS_LLM_API_KEY;
  const model = process.env.CONTRACTS_LLM_MODEL ?? process.env.GOALS_LLM_MODEL;
  return baseUrl && apiKey && model ? { baseUrl, apiKey, model } : null;
}

export const enrichAmbiguousMerchants = internalAction({
  args: {
    normalizedKeys: v.array(v.string()),
    labelsByKey: v.optional(v.record(v.string(), v.string())),
    userId: v.string(),
  },
  returns: v.object({ enriched: v.number(), skipped: v.boolean() }),
  handler: async (
    ctx,
    args,
  ): Promise<{ enriched: number; skipped: boolean }> => {
    const cfg = getLlmConfig();
    if (!cfg || args.normalizedKeys.length === 0) {
      return { enriched: 0, skipped: true };
    }

    const uniqueKeys = [...new Set(args.normalizedKeys)].slice(
      0,
      MAX_KEYS_PER_BATCH,
    );
    const cached: string[] = await ctx.runQuery(
      internal.contracts.getCachedMerchantKeysInternal,
      { normalizedKeys: uniqueKeys },
    );
    const cachedSet = new Set(cached);
    const missing = uniqueKeys.filter((k) => !cachedSet.has(k));
    if (missing.length === 0) {
      return { enriched: 0, skipped: false };
    }

    const { messages, keyById } = buildMerchantEnrichmentMessages(
      missing.map((key) => ({
        key,
        label: args.labelsByKey?.[key] ?? key,
      })),
    );
    if (Object.keys(keyById).length === 0) {
      return { enriched: 0, skipped: false };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: 0,
          max_tokens: 3000,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        console.warn(`[contracts LLM] HTTP ${res.status} for model=${cfg.model}`);
        return { enriched: 0, skipped: false };
      }
      const body = (await res.json()) as {
        choices?: { message?: { content?: unknown } }[];
      };
      const raw = body.choices?.[0]?.message?.content;
      if (typeof raw !== "string") {
        console.warn("[contracts LLM] reply without string content");
        return { enriched: 0, skipped: false };
      }

      const entries = parseMerchantEnrichmentResponse(raw, keyById);
      if (entries.length === 0) {
        console.warn(
          `[contracts LLM] 0/${Object.keys(keyById).length} entries parsed (len=${raw.length})`,
        );
      }
      if (entries.length > 0) {
        await ctx.runMutation(
          internal.contracts.saveMerchantKnowledgeInternal,
          {
            entries,
            modelVersion: cfg.model,
          },
        );
        // Re-run detection so enriched names/categories apply immediately
        await ctx.scheduler.runAfter(0, internal.contracts.detectForUser, {
          userId: args.userId,
        });
      }
      return { enriched: entries.length, skipped: false };
    } catch (error) {
      console.warn(
        "[contracts LLM] enrichment failed:",
        describeError(error),
      );
      return { enriched: 0, skipped: false };
    } finally {
      clearTimeout(timer);
    }
  },
});
