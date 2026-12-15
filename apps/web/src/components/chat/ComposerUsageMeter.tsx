import { T, useGT, Var } from "gt-react";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type {
  EnvironmentId,
  OrchestrationV2ProviderTurn,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { antigravityWindowGroup, remainingPercent } from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useEffect, useEffectEvent, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { cacheReading, outputRateSampler, runOutputTokens } from "./ComposerUsageMeter.logic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { UsageAccessRow, type ThreadDetailsUsageInput } from "./ThreadDetailsUsage";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

type Props = ThreadDetailsUsageInput & {
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef | null;
  runId: string | null;
  providerThreadId: string | null;
  turns: readonly OrchestrationV2ProviderTurn[];
};

function Ring({ percent }: { percent: number | null }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      className="size-4 shrink-0 -rotate-90 stroke-current"
      fill="none"
      strokeWidth="2.5"
    >
      <circle cx="10" cy="10" r="8" className="text-muted-foreground/25" />
      {percent !== null && (
        <circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${percent} 100`} />
      )}
    </svg>
  );
}

function LiveSpeed({ threadRef, runId }: { threadRef: ScopedThreadRef; runId: string }) {
  const gt = useGT();
  const [rate, setRate] = useState(0);
  const readTokens = useEffectEvent(() =>
    runOutputTokens(
      appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(threadRef)),
      runId,
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sample the live output on a timer and release it when this run unmounts
  useEffect(() => {
    const sample = outputRateSampler();
    sample(performance.now(), readTokens());
    const timer = window.setInterval(() => {
      setRate(sample(performance.now(), readTokens()));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <SharedTooltipTrigger
      render={<span className="whitespace-nowrap text-2xs tabular-nums text-muted-foreground" />}
      label={gt`Estimated model output over the last 5 seconds. Tool output is excluded.`}
    >
      <T>
        ≈<Var>{rate}</Var> tokens/s
      </T>
    </SharedTooltipTrigger>
  );
}

function Quotas({ environmentId, providerInstanceId, model, providers, sources }: Props) {
  const gt = useGT();
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders);
  const [refreshing, setRefreshing] = useState(false);
  async function refresh() {
    setRefreshing(true);
    try {
      await refreshUsageLimits(environmentId, () =>
        refreshProviders({ environmentId, input: { limitsOnly: true, fresh: true } }),
      );
    } finally {
      setRefreshing(false);
    }
  }
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const limits = resolved?.kind === "instance" ? resolved.limits : null;
  const notice = limits && limitsNotice(limits);
  const windows =
    resolved?.kind === "pool" ? resolved.windows : notice ? [] : (limits?.windows ?? []);
  const provider = providers.find((p) => p.instanceId === providerInstanceId);
  const rows = [
    ...windows.map((window) => ({
      key: JSON.stringify([window.kind, window.id]),
      window,
      accountLabel: undefined,
      family:
        provider?.driver === "antigravity"
          ? [gt`Gemini Models`, gt`Claude and GPT Models`][antigravityWindowGroup(window).rank]
          : undefined,
    })),
    ...resolveThreadHttpQuotas(providerInstanceId, sources).map((row) => ({
      ...row,
      family: undefined,
    })),
  ];
  const groups = new Map<string | undefined, typeof rows>();
  for (const row of rows) {
    const entries = groups.get(row.family);
    if (entries) entries.push(row);
    else groups.set(row.family, [row]);
  }
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex items-center justify-between font-medium">
        <T>Usage limits</T>
        {canRefresh && !limits?.needsUsageAccess && (
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refresh()}
            className="text-muted-foreground hover:text-foreground"
          >
            {refreshing ? gt`Refreshing…` : gt`Refresh`}
          </button>
        )}
      </div>
      {limits?.needsUsageAccess && providerInstanceId !== null && (
        <div className="grid grid-cols-3">
          <UsageAccessRow
            environmentId={environmentId}
            instanceId={providerInstanceId}
            providers={providers}
          />
        </div>
      )}
      {!rows.length && <p className="text-muted-foreground">{notice ?? gt`No limits reported.`}</p>}
      {Array.from(groups, ([family, entries]) => (
        <div key={family ?? "other"} className="space-y-1.5">
          {family && <h4 className="font-medium">{family}</h4>}
          {(family
            ? entries.toSorted(
                (a, b) => Number(b.window.kind === "weekly") - Number(a.window.kind === "weekly"),
              )
            : entries
          ).map(({ key, window, accountLabel }) => {
            const pooled = "members" in window;
            const left = pooled ? window.remainingPercent : remainingPercent(window);
            const reset = pooled
              ? nextPoolReset(window, now)?.at
              : window.resetsAt
                ? Date.parse(window.resetsAt)
                : undefined;
            const standard = family || window.label === "Session" || window.label === "Weekly";
            const label =
              standard && "windowDurationMins" in window && window.windowDurationMins === 300
                ? gt`5h limit`
                : standard && window.kind === "weekly"
                  ? gt`Weekly limit`
                  : window.label;
            return (
              <div key={key} className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <div>{[accountLabel, label].filter(Boolean).join(" · ")}</div>
                  {reset != null && reset > now && (
                    <SharedTooltipTrigger
                      label={new Date(reset).toLocaleString("en-US")}
                      render={
                        <time
                          dateTime={new Date(reset).toISOString()}
                          className="text-2xs text-muted-foreground"
                        />
                      }
                    >{gt`Resets in ${{ remaining: formatDuration(reset - now) }}`}</SharedTooltipTrigger>
                  )}
                </div>
                <span>{gt`${{ percent: Math.round(left) }}% left`}</span>
                <span
                  className={
                    left <= 10
                      ? "text-error-foreground"
                      : left <= 20
                        ? "text-warning-foreground"
                        : "text-success"
                  }
                >
                  <Ring percent={left} />
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function UsageDetails(props: Props) {
  const gt = useGT();
  const usage = props.contextWindow;
  const format = (value: number) => formatContextWindowTokens(value, "en-US");
  const cache = cacheReading(props.turns, props.providerThreadId, usage);
  const percent = usage?.usedPercentage;
  return (
    <div className="space-y-3 text-xs tabular-nums">
      <PopoverTitle>
        <T>Context window</T>
      </PopoverTitle>
      {usage ? (
        <div className="space-y-2">
          <div className="flex justify-between">
            <span>
              {percent == null ? gt`Used` : gt`${{ percent: Math.round(percent) }}% used`}
            </span>
            <span>
              {format(usage.usedTokens)} / {usage.maxTokens ? format(usage.maxTokens) : gt`N/A`}{" "}
              <T>tokens</T>
            </span>
          </div>
          {percent != null && (
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-current" style={{ width: `${percent}%` }} />
            </div>
          )}
          <div className="flex justify-between gap-2 text-muted-foreground">
            <span>
              <T>Instructions, tools and conversation</T>
            </span>
            <span>{format(usage.usedTokens)}</span>
          </div>
          <div className="flex justify-between gap-2 text-muted-foreground">
            <span>
              <T>Free</T>
            </span>
            <span>{usage.remainingTokens == null ? gt`N/A` : format(usage.remainingTokens)}</span>
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground">
          <T>No context usage reported yet.</T>
        </p>
      )}
      <div className="space-y-1 border-t pt-3">
        <div className="flex justify-between">
          <span>
            <T>Cache hit rate</T>
          </span>
          <span>{cache ? `${cache.percent.toFixed(1)}%` : gt`N/A`}</span>
        </div>
        {cache && (
          <div className="flex justify-between gap-2 text-2xs text-muted-foreground">
            <span>
              {cache.fromTurn ? gt`Last turn · cached / input` : gt`Last request · cached / input`}
            </span>
            <span>
              {format(cache.cached)} / {format(cache.input)}
            </span>
          </div>
        )}
      </div>
      <Quotas {...props} />
    </div>
  );
}

export function ComposerUsageMeter(props: Props) {
  const gt = useGT();
  const percent = props.contextWindow?.usedPercentage ?? null;
  const label =
    percent === null
      ? gt`Context window and usage limits`
      : gt`Context: ${{ percent: Math.round(percent) }}% used`;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {props.runId && props.threadRef && (
        <LiveSpeed key={props.runId} runId={props.runId} threadRef={props.threadRef} />
      )}
      <Popover>
        <PopoverTrigger render={<Button size="icon-sm" variant="ghost" aria-label={label} />}>
          <span
            className={
              percent === null
                ? "text-muted-foreground"
                : percent >= 90
                  ? "text-error-foreground"
                  : percent >= 70
                    ? "text-warning"
                    : "text-success"
            }
          >
            <Ring percent={percent} />
          </span>
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" width="md" className="max-w-[calc(100vw-1.5rem)]">
          <UsageDetails {...props} />
        </PopoverPopup>
      </Popover>
    </div>
  );
}
