import type { OrchestrationV2ProviderTurn, ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { useThreadProjection } from "../../state/entities";
import {
  liveOutput,
  outputRateSampler,
  turnPerformance,
  usesO200k,
} from "./ComposerUsageMeter.logic";

type LiveProps = { threadRef: ScopedThreadRef | null; runId: string | null; model: string | null };
type Reading = {
  phase: ReturnType<typeof liveOutput>["phase"];
  rate: number | null;
  average: number | null;
  wait: number;
  tokenizer: boolean;
};
const initial: Reading = { phase: "waiting", rate: null, average: null, wait: 0, tokenizer: false };

export function useLiveSpeed({ threadRef, runId, model }: LiveProps) {
  const [reading, setReading] = useState<Reading & { runId: string }>();
  const atom = threadRef && runId ? environmentThreadDetails.threadAtom(threadRef) : null;
  const o200k = usesO200k(model);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sample the live projection independently of React render frequency
  useEffect(() => {
    if (!runId || !atom) return;
    let stopped = false;
    let tokenizer = false;
    let sampler = outputRateSampler();
    if (o200k) {
      void import("gpt-tokenizer/encoding/o200k_base")
        .then(({ createIncrementalCounter }) => {
          if (stopped) return;
          const counter = createIncrementalCounter({ disallowedSpecial: new Set() });
          tokenizer = true;
          sampler = outputRateSampler((text) => counter.update(text));
        })
        .catch(() => console.warn("Local token counter unavailable. Using a character estimate."));
    }
    let waitingSince = performance.now();
    const tick = () => {
      const now = performance.now();
      const projection = appAtomRegistry.get(atom)?.projection;
      const run = projection?.runs.findLast((r) => r.id === runId);
      const turn = run?.rootNodeId
        ? projection?.providerTurns.findLast(
            (t) => t.nodeId === run.rootNodeId && t.status === "running",
          )
        : null;
      const current = liveOutput(projection?.visibleTurnItems ?? [], runId, turn?.id);
      if (current.phase !== "waiting") waitingSince = now;
      const rate = sampler.sample(now, current);
      const average = sampler.average();
      const wait = current.phase === "waiting" ? Math.floor((now - waitingSince) / 1000) : 0;
      setReading((old) =>
        old?.runId === runId &&
        old.phase === current.phase &&
        old.rate === rate &&
        old.wait === wait &&
        old.tokenizer === tokenizer &&
        old.average === average
          ? old
          : { runId, phase: current.phase, rate, wait, average, tokenizer },
      );
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [runId, atom, o200k]);
  return reading?.runId === runId ? reading : initial;
}

export function AgentSpeed(props: LiveProps) {
  const reading = useLiveSpeed(props);
  return <LiveSpeed reading={reading} />;
}

export function LiveSpeed({ reading }: { reading: Reading }) {
  const gt = useGT();
  const { phase, rate, wait } = reading;
  return (
    <span className="whitespace-nowrap text-2xs tabular-nums text-muted-foreground">
      {phase === "tools"
        ? gt`Running tools`
        : phase === "waiting"
          ? wait
            ? gt`Waiting · ${{ seconds: wait }}s`
            : gt`Waiting`
          : rate === null
            ? phase === "thinking"
              ? gt`Thinking`
              : gt`Generating`
            : phase === "thinking"
              ? gt`Thinking · ≈${{ rate }} tokens/s`
              : gt`≈${{ rate }} tokens/s`}
    </span>
  );
}

const seconds = (ms: number) => (ms / 1000).toFixed(2) + "s";

export function GenerationDetails({
  reading,
  threadRef,
  providerThreadId,
  turns,
  runId,
}: {
  reading: Reading;
  threadRef: ScopedThreadRef | null;
  providerThreadId: string | null;
  turns: readonly OrchestrationV2ProviderTurn[];
  runId: string | null;
}) {
  const gt = useGT();
  const projection = useThreadProjection(threadRef)?.projection;
  const active = runId ? projection?.runs.findLast((run) => run.id === runId) : null;
  let turn: OrchestrationV2ProviderTurn | undefined;
  for (const candidate of turns) {
    if (
      !providerThreadId ||
      candidate.providerThreadId !== providerThreadId ||
      (runId && candidate.nodeId !== active?.rootNodeId)
    )
      continue;
    if (!turn || candidate.ordinal > turn.ordinal) turn = candidate;
  }
  if (!turn || turn.turnTokenUsage?.localCommand) return null;
  const timing = turnPerformance(turn, projection?.visibleTurnItems ?? []);
  const totals = turn.turnTokenUsage;
  const request = turn.tokenUsage;
  const useTurn = totals?.outputTokens != null;
  const usage = useTurn ? totals : request;
  const reasoning = useTurn ? totals.reasoningTokens : request?.reasoningOutputTokens;
  const other =
    usage?.outputTokens != null && reasoning != null && usage.outputTokens >= reasoning
      ? usage.outputTokens - reasoning
      : null;
  const rows: [string, string | null][] = [
    [
      gt`Live output`,
      runId && reading.rate !== null ? gt`≈${{ rate: reading.rate }} tokens/s` : null,
    ],
    [
      gt`Average while streaming`,
      runId && reading.average !== null ? gt`≈${{ rate: reading.average }} tokens/s` : null,
    ],
    [
      gt`Turn throughput`,
      timing.throughput === null ? null : gt`${{ rate: timing.throughput }} tokens/s`,
    ],
    [gt`First visible output`, timing.firstMs === null ? null : seconds(timing.firstMs)],
    [gt`Visible output time`, timing.streamMs === null ? null : seconds(timing.streamMs)],
    [gt`Tool execution`, timing.toolMs === null ? null : seconds(timing.toolMs)],
    [gt`Total duration`, timing.elapsed === null ? null : seconds(timing.elapsed)],
  ];
  const counts: [string, number | undefined][] = [
    [gt`Input`, usage?.inputTokens],
    [gt`Cached`, usage?.cachedInputTokens],
    [gt`Output`, usage?.outputTokens],
    [gt`Reasoning`, reasoning],
    [gt`Other output`, other ?? undefined],
  ];
  return (
    <section className="space-y-1 border-t pt-3">
      <h4 className="font-medium">
        <T>Generation performance</T>
      </h4>
      <dl className="space-y-1">
        {rows.map(
          ([name, value]) =>
            value != null && (
              <div className="flex justify-between gap-2" key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
      <p className="text-2xs text-muted-foreground">
        {runId
          ? reading.tokenizer
            ? gt`Visible text is counted locally with o200k_base. Tool waits are excluded.`
            : gt`Live speed is estimated from visible characters. Tool waits are excluded.`
          : gt`Turn throughput includes tool and wait time. Visible output excludes hidden reasoning.`}
      </p>
      {usage && (
        <>
          <h4 className="pt-2 font-medium">
            {useTurn
              ? totals.usageStatus === "complete"
                ? gt`Turn tokens`
                : gt`Turn tokens · partial`
              : gt`Last request tokens`}
          </h4>
          <dl className="space-y-1">
            {counts.map(
              ([name, value]) =>
                value != null && (
                  <div className="flex justify-between gap-2" key={name}>
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd>{value.toLocaleString("en-US")}</dd>
                  </div>
                ),
            )}
          </dl>
        </>
      )}
    </section>
  );
}
