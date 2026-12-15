import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts";

type Counts = {
  inputTokens?: number | null | undefined;
  cachedInputTokens?: number | null | undefined;
};

export function cacheReading(
  turns: readonly Pick<
    OrchestrationV2ProviderTurn,
    "providerThreadId" | "turnTokenUsage" | "ordinal"
  >[],
  threadId: string | null,
  context: Counts | null,
) {
  if (threadId === null) return null;
  let latest;
  for (const turn of turns) {
    if (turn.providerThreadId !== threadId || !turn.turnTokenUsage) continue;
    if (!latest || turn.ordinal > latest.ordinal) latest = turn;
  }
  // Turn totals include cached reads for both Codex and Antigravity. Older reports
  // may only carry the last model request. Never mix counters from different scopes.
  const totals = latest?.turnTokenUsage;
  const fromTurn = totals?.inputTokens != null && totals.cachedInputTokens != null;
  const counts = fromTurn ? totals : context;
  const input = counts?.inputTokens;
  const cached = counts?.cachedInputTokens;
  if (input == null || cached == null || input <= 0 || cached < 0 || cached > input) return null;
  return { input, cached, percent: (100 * cached) / input, fromTurn };
}

// Providers report exact counters at request boundaries, not for each text delta.
// Estimate visible output only, counting CJK characters separately from ASCII.
export function estimateOutputTokens(delta: string) {
  let tokens = 0;
  for (const character of delta) tokens += character.charCodeAt(0) < 128 ? 0.25 : 1;
  return tokens;
}
