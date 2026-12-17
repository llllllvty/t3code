import * as DateTime from "effect/DateTime";
import { ProviderThreadId, ProviderTurnId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  cacheReading,
  estimateOutputTokens,
  liveOutput,
  turnPerformance,
  usesO200k,
  outputRateSampler,
} from "./ComposerUsageMeter.logic";

describe("composer usage", () => {
  const thread = ProviderThreadId.make("active");
  const turn = {
    providerThreadId: thread,
    ordinal: 2,
    turnTokenUsage: {
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 14300,
      cachedInputTokens: 12119,
      outputTokens: 23,
    },
  } as const;

  it("uses the latest matching turn's normalized input, including Antigravity cache reads", () => {
    const older = {
      ...turn,
      ordinal: 1,
      turnTokenUsage: { ...turn.turnTokenUsage, cachedInputTokens: 0 },
    };
    const other = { ...older, ordinal: 3, providerThreadId: ProviderThreadId.make("other") };
    expect(cacheReading([turn, older, other], thread, null)?.percent).toBeCloseTo(84.75, 2);
    expect(cacheReading([other], thread, null)).toBeNull();
  });

  it("uses a matching Codex request pair while waiting for turn totals", () => {
    expect(cacheReading([], thread, { inputTokens: 2000, cachedInputTokens: 0 })).toEqual({
      input: 2000,
      cached: 0,
      percent: 0,
      fromTurn: false,
    });
    expect(cacheReading([], thread, { inputTokens: 100 })).toBeNull();
    expect(cacheReading([], thread, { inputTokens: 0, cachedInputTokens: 0 })).toBeNull();
    expect(cacheReading([], thread, { inputTokens: 5, cachedInputTokens: 6 })).toBeNull();
    expect(cacheReading([turn], null, { inputTokens: 8, cachedInputTokens: 5 })).toBeNull();
  });

  it("estimates only the supplied output delta", () => {
    expect(estimateOutputTokens("")).toBe(0);
    expect(estimateOutputTokens("abcd中文")).toBe(3);
  });

  const item = {
    id: "one",
    runId: "active",
    type: "assistant_message",
    status: "running",
    streaming: true,
    text: "abcd中文",
  };
  it("isolates streams, proposals and tool output across agents and runs", () => {
    const read = (entry: typeof item) => liveOutput([{ item: entry }], "active", "root");
    const root = { ...item, providerTurnId: "root", nodeId: "message-node" };
    const child = { ...item, providerTurnId: "child", type: "reasoning" };
    expect(liveOutput([{ item: root }, { item: child }], "active", "root").phase).toBe("output");
    expect(read(item).phase).toBe("output");
    expect(read({ ...item, type: "reasoning" }).phase).toBe("thinking");
    expect(read({ ...item, runId: "old" }).phase).toBe("waiting");
    expect(read({ ...item, streaming: false }).phase).toBe("waiting");
    expect(read({ ...item, type: "command_execution" }).phase).toBe("tools");
    expect(
      liveOutput([{ item }, { item: { ...item, type: "dynamic_tool" } }], "active").phase,
    ).toBe("tools");
    expect(
      liveOutput([{ item: { ...item, providerTurnId: "other" } }], "active", "root").phase,
    ).toBe("waiting");
    expect(
      liveOutput([{ item: { ...item, type: "proposed_plan", markdown: "plan" } }], "active").text,
    ).toBe("plan");
  });

  it("excludes first chunks, command waits, stream replacements and background pauses", () => {
    const { sample, average } = outputRateSampler();
    const stream = (n: number, id = "A") => ({
      phase: "output" as const,
      id,
      text: "中".repeat(n),
    });
    expect(sample(0, stream(500))).toBeNull();
    expect(sample(1000, stream(530))).toBe(30);
    expect(sample(2000, stream(530))).toBe(30);
    expect(sample(2500, { phase: "tools", id: null, text: "" })).toBeNull();
    expect(sample(9000, stream(100, "B"))).toBeNull();
    expect(sample(9500, stream(120, "B"))).toBe(40);
    expect(sample(9600, stream(5, "B"))).toBeNull();
    expect(sample(15000, stream(700, "B"))).toBeNull();
    expect(sample(16000, stream(800, "B"))).toBe(100);
    expect(sample(19000, stream(800, "B"))).toBeNull();
    expect(average()).toBe(60);
  });

  it("uses the local GPT encoding only for supported models and handles special text", async () => {
    expect(usesO200k("gpt-5.4")).toBe(true);
    expect(usesO200k("gemini-4-neon")).toBe(false);
    const { createIncrementalCounter, countTokens } =
      await import("gpt-tokenizer/encoding/o200k_base");
    const opts = { disallowedSpecial: new Set<string>() };
    const counter = createIncrementalCounter(opts);
    const { sample } = outputRateSampler((text) => counter.update(text));
    const initial = "hello";
    const text = initial + " world 中文 <|endoftext|>";
    expect(sample(0, { id: "X", phase: "output", text: initial })).toBeNull();
    expect(sample(1000, { id: "X", phase: "output", text })).toBe(
      countTokens(text, opts) - countTokens(initial, opts),
    );
  });

  it("counts overlapping tools once and keeps reported output inclusive of reasoning", () => {
    const id = ProviderTurnId.make("p");
    const time = (s: number) => DateTime.makeUnsafe(100000 + s * 1000);
    const row = (type: string, start: number, end: number) => ({
      item: { ...item, type, startedAt: time(start), completedAt: time(end), providerTurnId: id },
    });
    const providerTurn = {
      ...turn,
      id,
      startedAt: time(0),
      completedAt: time(10),
      turnTokenUsage: { ...turn.turnTokenUsage, outputTokens: 250, reasoningTokens: 120 },
    };
    const stats = turnPerformance(providerTurn, [
      row("reasoning", 1, 3),
      row("command_execution", 3, 6),
      row("dynamic_tool", 4, 7),
      row("assistant_message", 6, 10),
    ]);
    expect(stats).toEqual({
      firstMs: 1000,
      toolMs: 4000,
      streamMs: 5000,
      elapsed: 10000,
      throughput: 25,
    });
    expect(turnPerformance({ ...providerTurn, completedAt: null }, []).throughput).toBeNull();
    expect(
      turnPerformance(
        {
          ...providerTurn,
          turnTokenUsage: { ...providerTurn.turnTokenUsage, usageStatus: "partial" },
        },
        [],
      ).throughput,
    ).toBeNull();
  });
});
