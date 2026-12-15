import type { OrchestrationV2ProviderTurn, ScopedThreadRef } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { useEffect, useEffectEvent, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { useAssistantMessageText, useQuietThreadVisibleTurnItems } from "../../state/entities";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { cacheReading, estimateOutputTokens } from "./ComposerUsageMeter.logic";
import type { ThreadDetailsUsageInput } from "./ThreadDetailsUsage";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

type Props = ThreadDetailsUsageInput & {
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
      className="size-4 shrink-0 -rotate-90 fill-none stroke-current"
      strokeWidth="2.5"
    >
      <circle cx="10" cy="10" r="8" className="text-muted-foreground/25" />
      {percent !== null && (
        <circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${percent} 100`} />
      )}
    </svg>
  );
}

function StreamSpeed({ threadRef, itemId }: { threadRef: ScopedThreadRef; itemId: string }) {
  const text = useAssistantMessageText(threadRef, itemId);
  const readText = useEffectEvent(() => text ?? "");
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    // Start at the current length so reopening a running thread does not count history.
    let offset = readText().length;
    let previous = performance.now();
    const timer = window.setInterval(() => {
      const current = readText();
      const now = performance.now();
      const elapsed = now - previous;
      const tokens = estimateOutputTokens(current.slice(offset));
      setRate(elapsed > 0 ? Math.round((10000 * tokens) / elapsed) / 10 : null);
      offset = current.length;
      previous = now;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return rate === null ? "…" : `≈${rate}`;
}

function LiveSpeed({ threadRef, runId }: { threadRef: ScopedThreadRef; runId: string }) {
  const row = useQuietThreadVisibleTurnItems(threadRef).findLast(
    ({ item }) => item.runId === runId && item.type === "assistant_message" && item.streaming,
  );
  return (
    <span
      className="whitespace-nowrap text-2xs tabular-nums text-muted-foreground"
      title="Estimated visible output tokens per second"
    >
      {row ? <StreamSpeed key={row.item.id} threadRef={threadRef} itemId={row.item.id} /> : "—"}{" "}
      tokens/s
    </span>
  );
}

function Quotas({ providerInstanceId, model, providers, sources }: ThreadDetailsUsageInput) {
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const limits = resolved?.kind === "instance" ? resolved.limits : null;
  const notice = limits && limitsNotice(limits);
  const windows =
    resolved?.kind === "pool" ? resolved.windows : notice ? [] : (limits?.windows ?? []);
  const rows = [
    ...windows.map((window) => ({ key: window.id, window, accountLabel: undefined })),
    ...resolveThreadHttpQuotas(providerInstanceId, sources),
  ];
  const provider = providers.find((p) => p.instanceId === providerInstanceId);
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="font-medium">Usage limits</div>
      {!rows.length && <p className="text-muted-foreground">{notice ?? "No limits reported."}</p>}
      {rows.map(({ key, window, accountLabel }) => {
        const pooled = "members" in window;
        const left = pooled ? window.remainingPercent : remainingPercent(window);
        const reset = pooled
          ? nextPoolReset(window, now)?.at
          : window.resetsAt
            ? Date.parse(window.resetsAt)
            : undefined;
        const antigravity = provider?.driver === "antigravity";
        const family =
          antigravity && window.id.startsWith("gemini-")
            ? "Gemini"
            : antigravity && window.id.startsWith("3p-")
              ? "Claude and GPT"
              : null;
        const standard = family || window.label === "Session" || window.label === "Weekly";
        const label =
          standard && "windowDurationMins" in window && window.windowDurationMins === 300
            ? "5h limit"
            : standard && window.kind === "weekly"
              ? "Weekly limit"
              : window.label;
        return (
          <div key={key} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div>{[accountLabel, family, label].filter(Boolean).join(" · ")}</div>
              {reset != null && reset > now && (
                <div className="text-2xs text-muted-foreground">{`Resets in ${formatDuration(reset - now)}`}</div>
              )}
            </div>
            <span>{`${Math.round(left)}% left`}</span>
            <span
              className={
                left <= 10
                  ? "text-error-foreground"
                  : left <= 20
                    ? "text-warning-foreground"
                    : "text-emerald-500"
              }
            >
              <Ring percent={left} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

function UsageDetails(props: Props) {
  const usage = props.contextWindow;
  const format = (value: number) => formatContextWindowTokens(value, "en-US");
  const cache = cacheReading(props.turns, props.providerThreadId, usage);
  const percent = usage?.usedPercentage;
  return (
    <div className="space-y-3 text-xs tabular-nums">
      <PopoverTitle>Context window</PopoverTitle>
      {usage ? (
        <div className="space-y-2">
          <div className="flex justify-between">
            <span>{percent == null ? "Used" : `${Math.round(percent)}% used`}</span>
            <span>
              {format(usage.usedTokens)} / {usage.maxTokens ? format(usage.maxTokens) : "—"} tokens
            </span>
          </div>
          {percent != null && (
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-current" style={{ width: `${percent}%` }} />
            </div>
          )}
          <div className="flex justify-between gap-2 text-muted-foreground">
            <span>Instructions, tools and conversation</span>
            <span>{format(usage.usedTokens)}</span>
          </div>
          <div className="flex justify-between gap-2 text-muted-foreground">
            <span>Free</span>
            <span>{usage.remainingTokens == null ? "—" : format(usage.remainingTokens)}</span>
          </div>
        </div>
      ) : (
        <p className="text-muted-foreground">No context usage reported yet.</p>
      )}
      <div className="space-y-1 border-t pt-3">
        <div className="flex justify-between">
          <span>Cache hit rate</span>
          <span>{cache ? `${cache.percent.toFixed(1)}%` : "—"}</span>
        </div>
        {cache && (
          <div className="flex justify-between gap-2 text-2xs text-muted-foreground">
            <span>
              {cache.fromTurn ? "Last turn · cached / input" : "Last request · cached / input"}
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
  const percent = props.contextWindow?.usedPercentage ?? null;
  const label =
    percent === null ? "Context window and usage limits" : `Context: ${Math.round(percent)}% used`;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {props.runId && props.threadRef && (
        <LiveSpeed runId={props.runId} threadRef={props.threadRef} />
      )}
      <Popover>
        <PopoverTrigger
          type="button"
          title={label}
          aria-label={label}
          className="flex size-7 items-center justify-center rounded-full hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            className={
              percent === null
                ? "text-muted-foreground"
                : percent >= 90
                  ? "text-error-foreground"
                  : percent >= 70
                    ? "text-amber-500"
                    : "text-emerald-500"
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
