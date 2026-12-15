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

type OutputItem = {
  runId: string | null;
  type: string;
  text?: string | undefined;
  markdown?: string | undefined;
};

// Keep completed messages and plans across tool calls. Tool output is not model output.
export function runOutputTokens(rows: readonly { item: OutputItem }[], runId: string) {
  let tokens = 0;
  for (const { item } of rows) {
    if (item.runId !== runId) continue;
    if (item.type === "assistant_message" || item.type === "reasoning") {
      tokens += estimateOutputTokens(item.text ?? "");
    } else if (item.type === "proposed_plan") {
      tokens += estimateOutputTokens(item.markdown ?? "");
    }
  }
  return tokens;
}

export function outputRateSampler() {
  const samples: { time: number; tokens: number }[] = [];
  return (time: number, tokens: number) => {
    samples.push({ time, tokens });
    while (samples.length > 2 && samples[1]!.time <= time - 5000) samples.shift();
    const first = samples[0]!;
    const elapsed = time - first.time;
    return elapsed > 0
      ? Math.max(0, Math.round((10000 * (tokens - first.tokens)) / elapsed) / 10)
      : 0;
  };
}
