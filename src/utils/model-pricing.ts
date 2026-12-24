// Bundled list-price table for the server-backed models in src/app-config.json's
// llmList. These are ESTIMATES: public STANDARD list prices as of the date below —
// no negotiated rates, no batch discounts, and deliberately NO promotional or
// introductory rates (those expire and would silently understate cost). Update
// PRICES_AS_OF when editing rates.
// Rates are USD per 1M tokens. cacheReadPerM/cacheWritePerM price the
// input_token_details.cache_read / cache_creation portions; uncached input
// (input_tokens minus both) bills at inputPerM. Anthropic convention: read =
// 0.1x input (0.05x on Opus/Sonnet 5.6), write = 1.25x input. OpenAI also bills
// cache writes at 1.25x input, but LangChain's OpenAI converter surfaces only
// cache_read (never cache_creation), so written tokens land in the uncached bucket
// and the 0.25x write surcharge is invisible to this estimate; Gemini reports
// cache_creation 0.
// Not modeled: long-context tiers (OpenAI bills the WHOLE request at 2x input /
// 1.5x output above 272K input tokens; claude-haiku-5-5 bills 5x above 100K;
// gemini-3.1-pro has >200K tiers). DAVAI turns are far below those thresholds today.

export interface IUsage {
  input_tokens: number;
  output_tokens: number;
  input_token_details?: { cache_read?: number; cache_creation?: number };
}

export interface IModelCost { inputCost: number; outputCost: number; totalCost: number }

export const PRICES_AS_OF = "2026-12-24";

interface IModelRates { inputPerM: number; outputPerM: number; cacheReadPerM: number; cacheWritePerM: number }

const RATES: Record<string, IModelRates> = {
  // OpenAI. Cache writes use the 30-minute rate (1.25x input); see the header note on
  // why written tokens are invisible to this estimate.
  "gpt-6.2-sol":   { inputPerM: 2,    outputPerM: 10,   cacheReadPerM: 0.10,  cacheWritePerM: 2.50 },
  "gpt-6.1-terra": { inputPerM: 1,    outputPerM: 5,    cacheReadPerM: 0.05,  cacheWritePerM: 1.25 },
  "gpt-5.6-luna":  { inputPerM: 0.20, outputPerM: 1.20, cacheReadPerM: 0.02,  cacheWritePerM: 0.25 },
  // Anthropic (5-minute cache write 1.25x; read 0.05x on Opus/Sonnet 5.6, 0.1x on Haiku).
  // Haiku 5.5 uses the rate for prompts up to 100K tokens.
  "claude-opus-5-6":   { inputPerM: 4,    outputPerM: 20,   cacheReadPerM: 0.20, cacheWritePerM: 5 },
  "claude-sonnet-5-6": { inputPerM: 2,    outputPerM: 10,   cacheReadPerM: 0.10, cacheWritePerM: 2.50 },
  "claude-haiku-5-5":  { inputPerM: 0.10, outputPerM: 0.50, cacheReadPerM: 0.01, cacheWritePerM: 0.125 },
  // Google. 3.8-flash and 3.7-flash use the standard rate effective 2027-01-01 (the
  // 0.75/3.75 rate through 2026-12-31 is excluded per the no-promo policy).
  "gemini-3.8-flash":      { inputPerM: 1.50, outputPerM: 7.50, cacheReadPerM: 0.15, cacheWritePerM: 1.50 },
  "gemini-3.7-flash":      { inputPerM: 1.50, outputPerM: 7.50, cacheReadPerM: 0.15, cacheWritePerM: 1.50 },
  "gemini-3.5-flash-lite": { inputPerM: 0.30, outputPerM: 2.50, cacheReadPerM: 0.03, cacheWritePerM: 0.30 },
  "gemini-3.1-pro-preview": { inputPerM: 2,   outputPerM: 12,   cacheReadPerM: 0.20,  cacheWritePerM: 2 },
};

export function costForUsage(modelId: string, usage: IUsage): IModelCost | undefined {
  const rates = RATES[modelId];
  if (!rates) return undefined;
  const cacheRead = usage.input_token_details?.cache_read ?? 0;
  const cacheWrite = usage.input_token_details?.cache_creation ?? 0;
  const uncached = Math.max(0, usage.input_tokens - cacheRead - cacheWrite);
  const inputCost = (uncached * rates.inputPerM + cacheRead * rates.cacheReadPerM +
    cacheWrite * rates.cacheWritePerM) / 1_000_000;
  const outputCost = (usage.output_tokens * rates.outputPerM) / 1_000_000;
  return { inputCost, outputCost, totalCost: inputCost + outputCost };
}
