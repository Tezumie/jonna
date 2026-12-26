// Model prices for the usage display (D199): dollars per million tokens. The user's agent.prices
// win, then what the provider lists (OpenRouter's /models), then the built-in list below — the
// published list prices of common hosted models, approximate and dated (December 2026); a model
// that isn't listed has no cost shown rather than a guess. One price per model: where a provider
// charges more for long prompts or at busy hours, the note beside the entry says which is listed.
// DOM-free and tested.

/** Dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/**
 * By model id prefix (the longest prefix that matches wins, so dated ids like
 * "claude-sonnet-4-5-20250929" find "claude-sonnet-4-5"). Anthropic's cache writes (5 minutes)
 * are 1.25× the input price and its cache reads 0.1×, less on the newer models (`cacheRead`);
 * OpenAI's, Google's, DeepSeek's and xAI's cached input is listed per model.
 */
const anthropic = (input: number, output: number, cacheRead?: number): ModelPrice => ({
  input,
  output,
  cacheRead: cacheRead ?? Math.round(input * 0.1 * 1000) / 1000,
  cacheWrite: Math.round(input * 1.25 * 1000) / 1000,
});

export const DEFAULT_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-fable-5-2": anthropic(8, 40, 0.2),
  "claude-mythos-5-2": anthropic(8, 40, 0.2),
  "claude-fable-5-1": anthropic(10, 50, 0.25),
  "claude-mythos-5-1": anthropic(10, 50, 0.25),
  "claude-fable-5": anthropic(10, 50),
  "claude-mythos-5": anthropic(10, 50),
  "claude-opus-5-6": anthropic(4, 20, 0.2),
  "claude-opus-5-5": anthropic(4, 20, 0.2),
  "claude-opus-5": anthropic(5, 25),
  "claude-opus-4-8": anthropic(5, 25),
  "claude-opus-4-7": anthropic(5, 25),
  "claude-opus-4-6": anthropic(5, 25),
  "claude-opus-4-5": anthropic(5, 25),
  "claude-opus-4-1": anthropic(15, 75),
  "claude-opus-4": anthropic(15, 75),
  "claude-sonnet-5-6": anthropic(2, 10, 0.1),
  "claude-sonnet-5-5": anthropic(2, 10, 0.1),
  "claude-sonnet-5": anthropic(2, 10),
  "claude-sonnet-4-6": anthropic(3, 15),
  "claude-sonnet-4-5": anthropic(3, 15),
  "claude-sonnet-4": anthropic(3, 15),
  "claude-3-7-sonnet": anthropic(3, 15),
  "claude-3-5-sonnet": anthropic(3, 15),
  // Prompts up to 100,000 tokens; a longer one is charged five times this.
  "claude-haiku-5-5": anthropic(0.1, 0.5),
  "claude-haiku-4-5": anthropic(1, 5),
  "claude-3-5-haiku": anthropic(0.8, 4),
  "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4 },
  "gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.4 },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1 },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1 },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1 },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2 },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "gpt-5.6-sol": { input: 5, output: 30, cacheRead: 0.5 },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2 },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02 },
  // gpt-5.5 and gpt-5.4: prompts under 272,000 tokens.
  "gpt-5.5": { input: 5, output: 30, cacheRead: 0.5 },
  "gpt-5.4-nano": { input: 0.2, output: 1.25, cacheRead: 0.02 },
  "gpt-5.4-mini": { input: 0.75, output: 4.5, cacheRead: 0.075 },
  "gpt-5.4": { input: 2.5, output: 15, cacheRead: 0.25 },
  "gpt-5.2": { input: 1.75, output: 14, cacheRead: 0.175 },
  "gpt-5.1": { input: 1.25, output: 10, cacheRead: 0.125 },
  "gpt-5-nano": { input: 0.05, output: 0.4, cacheRead: 0.005 },
  "gpt-5-mini": { input: 0.25, output: 2, cacheRead: 0.025 },
  "gpt-5": { input: 1.25, output: 10, cacheRead: 0.125 },
  "gpt-4.1-nano": { input: 0.1, output: 0.4, cacheRead: 0.025 },
  "gpt-4.1-mini": { input: 0.4, output: 1.6, cacheRead: 0.1 },
  "gpt-4.1": { input: 2, output: 8, cacheRead: 0.5 },
  "gpt-4o-mini": { input: 0.15, output: 0.6, cacheRead: 0.075 },
  "gpt-4o": { input: 2.5, output: 10, cacheRead: 1.25 },
  "o4-mini": { input: 1.1, output: 4.4, cacheRead: 0.275 },
  o3: { input: 2, output: 8, cacheRead: 0.5 },
  "gemini-4-carbon": { input: 4, output: 20, cacheRead: 0.2 },
  "gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075 },
  "gemini-helium": { input: 1.5, output: 7.5, cacheRead: 0.075 },
  // The two Flash models' prices from January 1, 2027 (half of this until then).
  "gemini-3.8-flash": { input: 1.5, output: 7.5, cacheRead: 0.15 },
  "gemini-3.6-flash": { input: 1.5, output: 7.5, cacheRead: 0.15 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cacheRead: 0.03 },
  // Prompts up to 200,000 tokens.
  "gemini-3.1-pro-preview": { input: 2, output: 12, cacheRead: 0.2 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5, cacheRead: 0.025 },
  "gemini-3-flash-preview": { input: 0.5, output: 3, cacheRead: 0.05 },
  "gemini-2.5-flash-lite": { input: 0.1, output: 0.4, cacheRead: 0.01 },
  // DeepSeek's peak-hour prices (half of this off-peak).
  "deepseek-flash": { input: 0.3, output: 1.2, cacheRead: 0.006 },
  "deepseek-v4-pro": { input: 1.32, output: 3.96, cacheRead: 0.044 },
  // xAI: prompts under 200,000 tokens.
  "grok-4.7": { input: 2, output: 6, cacheRead: 0.5 },
  "grok-4.6": { input: 2, output: 6, cacheRead: 0.5 },
  "grok-4.5": { input: 2, output: 6, cacheRead: 0.3 },
  "grok-4.3": { input: 1.25, output: 2.5, cacheRead: 0.2 },
};

export interface Totals {
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/**
 * Cost in dollars of `t` at `price` (null when unknown). Input counts every prompt token, cached
 * ones included: those are charged at the cache rates instead. Rounded to `digits` decimals (the
 * usage log keeps 8: a short completion on a cheap model costs millionths).
 */
export function costOf(t: Totals, price: ModelPrice | undefined, digits = 4): number | null {
  if (!price) return null;
  const fresh = Math.max(0, t.input - t.cacheRead - t.cacheWrite);
  const dollars =
    fresh * price.input +
    t.cacheRead * (price.cacheRead ?? price.input) +
    t.cacheWrite * (price.cacheWrite ?? price.input) +
    t.output * price.output;
  const scale = 10 ** digits;
  return Math.round((dollars / 1_000_000) * scale) / scale;
}

const DATED = /^(\d{6,}|\d{4}-\d{2}-\d{2}|latest)$/;

function valid(p: unknown): p is ModelPrice {
  const x = p as Partial<ModelPrice> | null;
  return !!x && typeof x.input === "number" && typeof x.output === "number";
}

/** The built-in price for a model id ("anthropic/claude-sonnet-4-5-2025…", "gpt-4o"…), if any. */
export function defaultPrice(model: string): ModelPrice | undefined {
  // OpenRouter ids carry the vendor ("openai/gpt-4o"); the provider part of a key is dropped too.
  const id = model.slice(model.lastIndexOf("/") + 1).toLowerCase();
  let best: string | undefined;
  for (const key of Object.keys(DEFAULT_PRICES))
    if (
      (id === key ||
        id.startsWith(`${key}:`) ||
        // Only a date or "latest" after the id: "o3-pro" and "gpt-5-pro" cost far more than "o3"
        // and "gpt-5", and an unknown variant shows no cost rather than a wrong one.
        (id.startsWith(`${key}-`) && DATED.test(id.slice(key.length + 1)))) &&
      key.length > (best?.length ?? 0)
    )
      best = key;
  return best ? DEFAULT_PRICES[best] : undefined;
}

/**
 * The price for "provider/model": agent.prices (the whole key, then the model id), then the
 * provider's listed price, then the built-in list.
 */
export function resolvePrice(
  model: string | null,
  userPrices: Record<string, unknown> | undefined,
  listed?: ModelPrice | null,
): ModelPrice | undefined {
  if (!model) return undefined;
  const short = model.slice(model.indexOf("/") + 1);
  const own = userPrices?.[model] ?? userPrices?.[short];
  if (valid(own)) return own;
  if (listed && valid(listed)) return listed;
  return defaultPrice(model);
}

/** "$0.0123", "$1.20", "<$0.01" (null: no price known). */
export function formatCost(dollars: number | null): string {
  if (dollars === null) return "";
  if (dollars === 0) return "$0";
  if (dollars < 0.01) return dollars < 0.0001 ? "<$0.0001" : `$${dollars.toFixed(4)}`;
  return `$${dollars.toFixed(dollars < 1 ? 3 : 2)}`;
}

export type BudgetState = "ok" | "warn" | "over";

/** Where a chat's cost stands against its budget (0: no budget). Warns from 80 %. */
export function budgetState(cost: number | null, budget: number): BudgetState {
  if (!budget || budget <= 0 || cost === null) return "ok";
  if (cost >= budget) return "over";
  return cost >= budget * 0.8 ? "warn" : "ok";
}
