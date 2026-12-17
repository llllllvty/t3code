import * as DateTime from "effect/DateTime";
import type { OrchestrationV2ProviderTurn, OrchestrationV2TurnItem } from "@t3tools/contracts";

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

const tools = new Set([
  "command_execution",
  "file_search",
  "file_change",
  "web_search",
  "dynamic_tool",
]);

type OutputItem = {
  id: string;
  runId: string | null;
  type: string;
  status: string;
  providerTurnId?: string | null;
  parentItemId?: string | null;
  delivery?: string | undefined;
  text?: string | undefined;
  markdown?: string;
  streaming?: boolean;
};

function outputText(item: OutputItem) {
  if (item.type === "proposed_plan") return item.markdown;
  if (item.type === "reasoning" || (item.type === "assistant_message" && item.delivery !== "async"))
    return item.text;
  return undefined;
}

// Read only the current output stream. Historical rows can be folded, restored or
// trimmed without representing new model output.
export function liveOutput(
  rows: readonly { item: OutputItem }[],
  runId: string,
  providerTurnId?: string | null,
) {
  let tool = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const { item } = rows[i]!;
    if (
      item.runId !== runId ||
      item.parentItemId ||
      (providerTurnId && item.providerTurnId && item.providerTurnId !== providerTurnId)
    )
      continue;
    if (tools.has(item.type)) {
      if (item.status === "running") tool = true;
      continue;
    }
    const text = outputText(item);
    if (text && item.streaming && !tool)
      return {
        phase: item.type === "reasoning" ? "thinking" : "output",
        id: item.id,
        text,
      } as const;
  }
  return { phase: tool ? "tools" : "waiting", id: null, text: "" } as const;
}

export function usesO200k(model: string | null) {
  return !!model && /^(?:gpt-5|gpt-4o|gpt-4\.[15]|o1|o3|o4-mini)(?:[.-]|$)/i.test(model);
}

// A first chunk can contain many tokens. Exclude that entire baseline and count
// only growth between observed chunks, never tool time or a tab suspended in the background.
export function outputRateSampler(count: (text: string) => number = estimateOutputTokens) {
  let previous: ReturnType<typeof liveOutput> | undefined;
  let lastChange = 0;
  let totalTokens = 0;
  let totalMs = 0;
  let samples: { time: number; tokens: number }[] = [];
  const sample = (time: number, current: ReturnType<typeof liveOutput>) => {
    const restart =
      !current.id ||
      previous?.id !== current.id ||
      !current.text.startsWith(previous.text) ||
      time - lastChange > 2500;
    const changed = previous?.id !== current.id || previous?.text !== current.text;
    previous = current;
    if (restart) {
      samples = [];
      if (!current.id || !changed) return null;
    }
    if (changed) {
      lastChange = time;
      const tokens = count(current.text);
      const prior = samples.at(-1);
      if (prior && time > prior.time) {
        totalMs += time - prior.time;
        totalTokens += tokens - prior.tokens;
      }
      samples.push({ time, tokens });
    }
    while (samples.length > 2 && samples[1]!.time <= time - 5000) samples.shift();
    const first = samples[0],
      last = samples.at(-1);
    if (!first || !last || last.time - first.time < 500 || last.tokens <= first.tokens) return null;
    return Math.round((10000 * (last.tokens - first.tokens)) / (last.time - first.time)) / 10;
  };
  return {
    sample,
    average: () =>
      totalMs >= 500 && totalTokens > 0 ? Math.round((10000 * totalTokens) / totalMs) / 10 : null,
  };
}

type Interval = [number, number];

function coveredMs(intervals: Interval[]) {
  let end = 0,
    total = 0;
  for (const [from, to] of intervals.sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, to - Math.max(from, end));
    end = Math.max(end, to);
  }
  return total;
}

type TimedItem = OutputItem &
  Pick<OrchestrationV2TurnItem, "startedAt" | "completedAt" | "providerTurnId" | "deferredWork">;
export function turnPerformance(
  turn: Pick<OrchestrationV2ProviderTurn, "id" | "startedAt" | "completedAt" | "turnTokenUsage">,
  rows: readonly { item: TimedItem }[],
) {
  const usage = turn.turnTokenUsage;
  const start = turn.startedAt && DateTime.toEpochMillis(turn.startedAt);
  const end = turn.completedAt && DateTime.toEpochMillis(turn.completedAt);
  const elapsed = start !== null && end !== null && end > start ? end - start : null;
  const toolIntervals: Interval[] = [];
  const streams: Interval[] = [];
  let first: number | undefined;
  let incomplete = false;
  for (const { item } of rows) {
    if (item.providerTurnId !== turn.id || item.parentItemId) continue;
    if (item.deferredWork) incomplete = true;
    if (!item.startedAt || start === null) continue;
    const from = DateTime.toEpochMillis(item.startedAt);
    if (from < start || (end !== null && from > end)) continue;
    const to = item.completedAt
      ? Math.min(DateTime.toEpochMillis(item.completedAt), end ?? Infinity)
      : from;
    if (tools.has(item.type)) toolIntervals.push([from, to]);
    else if (outputText(item)) {
      first = Math.min(first ?? from, from);
      streams.push([from, to]);
    }
  }
  const toolMs = coveredMs(toolIntervals);
  const streamMs = coveredMs([...streams, ...toolIntervals]) - toolMs;
  // Whole-turn counts include hidden reasoning and tool arguments. Their only
  // matching time base is the whole turn, not the visible text intervals.
  const throughput =
    elapsed && usage?.usageStatus === "complete" && !usage.localCommand && usage.outputTokens > 0
      ? Math.round((10000 * usage.outputTokens) / elapsed) / 10
      : null;
  return {
    throughput,
    elapsed,
    firstMs: !incomplete && first !== undefined && start !== null ? first - start : null,
    toolMs: !incomplete && toolMs > 0 ? toolMs : null,
    streamMs: !incomplete && streamMs > 0 ? streamMs : null,
  };
}
