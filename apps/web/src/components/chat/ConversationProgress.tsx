import { useState } from "react";
import { T, msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, ArrowUpRightIcon } from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadActivityRun } from "@t3tools/client-runtime/state/thread-execution";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
import type {
  ScopedThreadRef,
  OrchestrationV2Subagent,
  OrchestrationV2ProjectedTurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { useThreadProjection, useThreadError } from "../../state/entities";
import { findLatestTaskList, type TaskListPlan } from "../../session-logic";

const labels = {
  queued: msg("Queued"),
  pending: msg("Pending"),
  starting: msg("Starting"),
  preparing: msg("Preparing"),
  running: msg("Running"),
  waiting: msg("Waiting"),
  completed: msg("Completed"),
  idle: msg("Idle"),
  failed: msg("Failed"),
  interrupted: msg("Interrupted"),
  cancelled: msg("Cancelled"),
  rolled_back: msg("Rolled back"),
  approval: msg("Needs approval"),
  user_input: msg("Needs input"),
};

type Status = keyof typeof labels;
type Props = {
  threadRef: ScopedThreadRef;
  runId: RunId | null;
  working: boolean;
  agents: readonly OrchestrationV2Subagent[];
  requests: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
  verbose: boolean;
  onOpen: (id: ThreadId) => Promise<void>;
};

export function ConversationProgress({
  threadRef,
  runId,
  working,
  agents,
  requests,
  verbose,
  onOpen,
}: Props) {
  const visible = agents.filter(
    (agent) =>
      (working && runId !== null && agent.runId === runId) ||
      isOrchestrationV2WorkActive(agent.status) ||
      (agent.childThreadId && requests?.has(agent.childThreadId)),
  );
  if (!working && !visible.length) return null;
  return (
    <div className="min-w-0 px-2 py-2 text-xs">
      <h3 className="px-2 pb-1 font-medium text-muted-foreground">
        <T>Agent progress</T>
      </h3>
      {visible.map((agent) => {
        const id = agent.childThreadId;
        return (
          <ProgressRow
            key={agent.id}
            threadRef={id ? scopeThreadRef(threadRef.environmentId, id) : null}
            agent={agent}
            request={id ? requests?.get(id) : undefined}
            verbose={verbose}
            onOpen={id ? () => void onOpen(id) : undefined}
          />
        );
      })}
      {working && runId && (
        <ProgressRow key={runId} threadRef={threadRef} parentRunId={runId} verbose={verbose} />
      )}
    </div>
  );
}

export function progressStatus(
  agent: Pick<OrchestrationV2Subagent, "status" | "parked"> | undefined,
  request: "approval" | "user_input" | undefined,
  runStatus: Status | undefined,
): Status {
  if (request) return request;
  if (agent?.parked || agent?.status === "waiting") return "waiting";
  if (agent && !isOrchestrationV2WorkActive(agent.status)) return agent.status;
  return runStatus ?? agent?.status ?? "running";
}

function ProgressRow({
  threadRef,
  agent,
  request,
  verbose,
  parentRunId,
  onOpen,
}: {
  threadRef: ScopedThreadRef | null;
  agent?: OrchestrationV2Subagent;
  request?: "approval" | "user_input" | undefined;
  verbose: boolean;
  parentRunId?: RunId;
  onOpen?: (() => void) | undefined;
}) {
  const gt = useGT();

  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const error = useThreadError(threadRef);
  const runId = parentRunId ?? (projection && deriveThreadActivityRun(projection)?.runId);
  const run = projection?.runs.find((candidate) => candidate.id === runId);
  const plan = findLatestTaskList(projection);
  const currentPlan = plan && (plan.reportedByRunId ?? plan.runId) === runId ? plan : null;

  const status = progressStatus(agent, request, run?.status);
  const model = run?.modelSelection.model ?? agent?.executedModel ?? agent?.model;
  const label = agent ? (agent.driver === "codex" ? "Codex" : agent.driver) : (model ?? gt`Agent`);
  const activity = recentActivity(projection?.visibleTurnItems ?? [], runId ?? null);
  if (!agent && !currentPlan && !activity.length) return null;
  return (
    <ProgressCard
      label={label}
      status={status}
      verbose={verbose}
      steps={currentPlan?.steps ?? []}
      activity={activity}
      detail={agent ? [model, agent.title].filter(Boolean).join(" · ") : label}
      progress={agent?.progress || agent?.title || ""}
      error={!!error}
      onOpen={onOpen}
    />
  );
}

export function ProgressCard({
  label,
  status,
  verbose,
  steps,
  activity,
  detail,
  progress,
  error,
  onOpen,
}: {
  label: string;
  status: Status;
  verbose: boolean;
  steps: TaskListPlan["steps"];
  activity: readonly Activity[];
  detail: string;
  progress: string;
  error: boolean;
  onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? verbose;
  const done = steps.filter((step) => step.status === "completed").length;
  const summary =
    steps.find((step) => step.status === "running")?.text ||
    progress ||
    activity.find((item) => !item.reasoning)?.text;
  return (
    <section className="border-b border-border/60 last:border-0">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
          className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-1.5 gap-y-0.5 rounded-md px-2 py-1.5 text-left hover:bg-muted"
        >
          <ChevronRightIcon className={open ? "size-3 shrink-0 rotate-90" : "size-3 shrink-0"} />
          <strong className="truncate font-medium">{label}</strong>
          <StatusLabel status={status} />
          {steps.length > 0 && (
            <span className="tabular-nums">
              {done}/{steps.length}
            </span>
          )}
          {summary && (
            <span className="col-span-3 col-start-2 truncate text-muted-foreground">{summary}</span>
          )}
        </button>
        {onOpen && (
          <button
            type="button"
            onClick={onOpen}
            aria-label={gt`Open ${{ agent: label }} conversation`}
            className="rounded p-1.5 hover:bg-muted"
          >
            <ArrowUpRightIcon className="size-3.5" />
          </button>
        )}
      </div>
      {open && (
        <div className="space-y-1 px-2 pb-2 wrap-anywhere">
          {detail && <p className="wrap-anywhere text-muted-foreground">{detail}</p>}
          {error ? (
            <p role="alert">{gt`Could not load live activity.`}</p>
          ) : !steps.length && !activity.length ? (
            <p className="text-muted-foreground">{progress || m(labels[status])}</p>
          ) : (
            <ProgressDetails steps={steps} activity={activity} />
          )}
        </div>
      )}
    </section>
  );
}

function StatusLabel({ status }: { status: Status }) {
  const m = useMessages();
  const color =
    status === "failed"
      ? "text-destructive"
      : status === "completed"
        ? "text-success-foreground"
        : status === "approval" || status === "user_input" || status === "waiting"
          ? "text-warning-foreground"
          : status === "running"
            ? "text-primary"
            : "text-muted-foreground";
  return <span className={color + " shrink-0 font-medium"}>{m(labels[status])}</span>;
}

type Activity = { id: string; text: string; status: Status; reasoning: boolean };

export function recentActivity(
  items: readonly OrchestrationV2ProjectedTurnItem[],
  runId: RunId | null,
) {
  const result: Activity[] = [];
  for (let i = items.length - 1; i >= 0 && result.length < 6; i--) {
    const { item, visibility } = items[i]!;
    if (visibility === "inherited" || item.runId !== runId) continue;
    let text: string;
    switch (item.type) {
      case "reasoning":
        text = item.text.trim();
        break;
      case "command_execution":
        text = item.title || item.input.trim().split(/\s+/, 1)[0] || "";
        break;
      case "file_change":
        text = item.fileName;
        break;
      case "file_search":
      case "web_search":
        text = item.title || item.type.replace("_", " ");
        break;
      case "dynamic_tool":
        text = item.title || item.toolName || "";
        break;
      default:
        continue;
    }
    if (text)
      result.push({
        id: item.id,
        text,
        reasoning: item.type === "reasoning",
        status:
          item.type === "command_execution" &&
          (item.outputIndicatesFailure || (item.exitCode !== undefined && item.exitCode !== 0))
            ? "failed"
            : item.status,
      });
  }
  return result;
}

function ProgressDetails({
  steps,
  activity,
}: {
  steps: TaskListPlan["steps"];
  activity: readonly Activity[];
}) {
  const gt = useGT();
  return (
    <>
      {steps.length > 0 && (
        <ol className="space-y-1">
          {steps.map((step, index) => (
            <li key={step.id} className="flex gap-2">
              <span className="tabular-nums">{index + 1}.</span>
              <span className="min-w-0 flex-1 wrap-anywhere">{step.text}</span>
              <StatusLabel status={step.status} />
            </li>
          ))}
        </ol>
      )}
      {activity.length > 0 && (
        <div className="space-y-1 border-t pt-1">
          <p className="text-muted-foreground">{gt`Recent activity · newest first`}</p>
          {activity.map((entry) => (
            <div key={entry.id} className={entry.reasoning ? "grid gap-0.5" : "flex gap-2"}>
              {entry.reasoning ? (
                <span className="shrink-0 text-muted-foreground">{gt`Reasoning summary`}</span>
              ) : (
                <StatusLabel status={entry.status} />
              )}
              <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{entry.text}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
