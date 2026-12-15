import { useState } from "react";
import { T, msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, ArrowUpRightIcon } from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadActivityRun } from "@t3tools/client-runtime/state/thread-execution";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
import type { ScopedThreadRef, OrchestrationV2Subagent, RunId, ThreadId } from "@t3tools/contracts";
import { useQuietThreadProjection, useThreadError } from "../../state/entities";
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
  if (!visible.length) return null;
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
  onOpen,
}: {
  threadRef: ScopedThreadRef | null;
  agent: OrchestrationV2Subagent;
  request?: "approval" | "user_input" | undefined;
  verbose: boolean;
  onOpen?: (() => void) | undefined;
}) {
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const error = useThreadError(threadRef);
  const runId = projection && deriveThreadActivityRun(projection)?.runId;
  const run = projection?.runs.find((candidate) => candidate.id === runId);
  const plan = findLatestTaskList(projection);
  const currentPlan = plan && (plan.reportedByRunId ?? plan.runId) === runId ? plan : null;

  const status = progressStatus(agent, request, run?.status);
  return (
    <ProgressCard
      label={agent.driver === "codex" ? "Codex" : agent.driver}
      title={agent.title}
      status={status}
      verbose={verbose}
      steps={currentPlan?.steps ?? []}
      error={!!error}
      onOpen={onOpen}
    />
  );
}

export function ProgressCard({
  label,
  title,
  status,
  verbose,
  steps,
  error,
  onOpen,
}: {
  label: string;
  title: string | null;
  status: Status;
  verbose: boolean;
  steps: TaskListPlan["steps"];
  error: boolean;
  onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? verbose;
  const done = steps.filter((step) => step.status === "completed").length;
  const heading = (
    <>
      {steps.length > 0 && (
        <ChevronRightIcon className={open ? "size-3 shrink-0 rotate-90" : "size-3 shrink-0"} />
      )}
      <strong className="min-w-0 flex-1 truncate font-medium">{label}</strong>
      <StatusLabel status={status} />
      {steps.length > 0 && (
        <span className="tabular-nums">
          {done}/{steps.length}
        </span>
      )}
    </>
  );
  return (
    <section className="border-b border-border/60 pb-1 last:border-0">
      <div className="flex items-center gap-1">
        {steps.length > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setExpanded(!open)}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-muted"
          >
            {heading}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5">{heading}</div>
        )}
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
      {title && title !== label && (
        <p className="line-clamp-2 px-2 pb-1 text-muted-foreground wrap-anywhere">{title}</p>
      )}
      {error && <p role="alert" className="px-2">{gt`Could not load task steps.`}</p>}
      {open && steps.length > 0 && (
        <ol className="space-y-1 px-2 pb-1">
          {steps.map((step, index) => (
            <li key={step.id} className="flex gap-2">
              <span className="tabular-nums">{index + 1}.</span>
              <span className="min-w-0 flex-1 wrap-anywhere">{step.text}</span>
              <StatusLabel status={step.status} />
            </li>
          ))}
        </ol>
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
