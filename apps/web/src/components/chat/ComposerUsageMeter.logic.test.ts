import { ProviderThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  cacheReading,
  estimateOutputTokens,
  runOutputTokens,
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

  it("tracks short messages between tool calls and excludes other runs and tool logs", () => {
    const item = { runId: "active", type: "assistant_message", text: "abcd中文" };
    expect(
      runOutputTokens(
        [
          { item },
          { item: { ...item, type: "reasoning" } },
          { item: { ...item, runId: "old" } },
          { item: { ...item, type: "command_execution" } },
          { item: { runId: "active", type: "proposed_plan", markdown: "abcd" } },
        ],
        "active",
      ),
    ).toBe(7);
  });

  it("starts with a baseline, decays during tools and resumes on new output", () => {
    const sample = outputRateSampler();
    expect(sample(0, 500)).toBe(0);
    expect(sample(1000, 530)).toBe(30);
    expect(sample(2000, 530)).toBe(15);
    expect(sample(6000, 530)).toBe(0);
    expect(sample(7000, 550)).toBe(4);
    expect(sample(8000, 100)).toBe(0);
  });
});
