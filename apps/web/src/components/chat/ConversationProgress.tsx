import { commandProgramName } from "@t3tools/client-runtime/work-log/command-label";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { AgentSpeed } from "./GenerationSpeed";
import { T, msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, ArrowUpRightIcon, ServerIcon } from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadActivityRun } from "@t3tools/client-runtime/state/thread-execution";
import { isOrchestrationV2WorkActive } from "@t3tools/contracts";
import type { ScopedThreadRef, OrchestrationV2Subagent, RunId, ThreadId } from "@t3tools/contracts";
import { useThreadProjection, useThreadError } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useLinkedThreadOpener } from "../../state/linkedThreadView";
import { findLatestTaskList } from "../../session-logic";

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
            parent={threadRef}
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

type WorkStep = { id: string; text: string; status: Status };

// These are observed actions, not a plan. A long-running action can outlive newer commands.
export function workUpdates(items: readonly OrchestrationV2ProjectedTurnItem[], runId: RunId) {
  const active: WorkStep[] = [];
  const recent: WorkStep[] = [];
  let update = "";
  for (let index = items.length - 1; index >= 0; index--) {
    const { item } = items[index]!;
    if (item.runId !== runId) continue;
    if (
      item.type === "assistant_message" &&
      item.phase === "commentary" &&
      !item.streaming &&
      !update
    ) {
      update = item.text.trim().split("\n", 1)[0] ?? "";
      continue;
    }
    const live =
      item.status === "running" || item.status === "waiting" || item.status === "pending";
    if (!live && recent.length >= 4) continue;
    let text: string;
    switch (item.type) {
      case "command_execution":
        text = item.title || commandProgramName(item.input) || "Shell command";
        break;
      case "file_change":
        text = item.title || item.fileName;
        break;
      case "file_search":
        text = item.title || "File search";
        break;
      case "web_search":
        text = item.title || "Web search";
        break;
      case "dynamic_tool":
        text = item.title || item.toolName || "Tool call";
        break;
      default:
        continue;
    }
    (live ? active : recent).push({ id: item.id, text, status: item.status });
  }
  return { update, steps: [...active, ...recent] };
}

function ProgressRow({
  parent,
  agent,
  request,
  verbose,
  onOpen,
}: {
  parent: ScopedThreadRef;
  agent: OrchestrationV2Subagent;
  request?: "approval" | "user_input" | undefined;
  verbose: boolean;
  onOpen?: (() => void) | undefined;
}) {
  const remote = agent.remoteChild;
  const machine = useEnvironment(remote?.environmentId ?? parent.environmentId);
  const opener = useLinkedThreadOpener(parent, remote, remote?.title ?? agent.title);
  const threadRef = remote
    ? machine?.connection.phase === "connected"
      ? scopeThreadRef(remote.environmentId, remote.threadId)
      : null
    : agent.childThreadId
      ? scopeThreadRef(parent.environmentId, agent.childThreadId)
      : null;
  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const error = useThreadError(threadRef);
  const runId = remote?.runId ?? (projection && deriveThreadActivityRun(projection)?.runId);
  const run = projection?.runs.find((candidate) => candidate.id === runId);
  const plan = findLatestTaskList(projection);
  const currentPlan = plan && (plan.reportedByRunId ?? plan.runId) === runId ? plan : null;

  const status = progressStatus(agent, request, run?.status);
  const work =
    !currentPlan && projection && runId && isOrchestrationV2WorkActive(agent.status)
      ? workUpdates(projection.visibleTurnItems, runId)
      : null;
  return (
    <ProgressCard
      label={agent.driver === "codex" ? "Codex" : agent.driver}
      speed={
        status === "running" &&
        threadRef &&
        runId &&
        run && (
          <AgentSpeed
            key={runId}
            threadRef={threadRef}
            runId={runId}
            model={run.modelSelection.model}
          />
        )
      }
      title={agent.title}
      machine={machine?.label ?? remote?.label ?? parent.environmentId}
      status={status}
      verbose={verbose}
      steps={currentPlan?.steps ?? work?.steps ?? []}
      update={work?.update}
      disconnected={!!remote && !threadRef}
      error={!!error}
      onOpen={opener ? () => opener.open("primary") : onOpen}
    />
  );
}

export function ProgressCard({
  label,
  machine,
  speed,
  title,
  status,
  verbose,
  steps,
  update,
  disconnected,
  error,
  onOpen,
}: {
  label: string;
  machine?: string;
  speed?: ReactNode;
  title: string | null;
  status: Status;
  verbose: boolean;
  steps: readonly WorkStep[];
  update?: string | undefined;
  disconnected?: boolean;
  error: boolean;
  onOpen: (() => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const open = expanded ?? verbose;
  const isWork = update !== undefined;
  const hasDetails = steps.length > 0 || !!update;
  const done = steps.filter((step) => step.status === "completed").length;
  const heading = (
    <>
      {hasDetails && (
        <ChevronRightIcon className={open ? "size-3 shrink-0 rotate-90" : "size-3 shrink-0"} />
      )}
      <strong className="min-w-0 flex-1 truncate font-medium">{label}</strong>
      <StatusLabel status={status} />
      {!isWork && steps.length > 0 && (
        <span className="tabular-nums">
          {done}/{steps.length}
        </span>
      )}
    </>
  );
  return (
    <section className="border-b border-border/60 pb-1 last:border-0">
      <div className="flex items-center gap-1">
        {hasDetails ? (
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
      <div className="flex min-w-0 flex-col gap-1 px-2 leading-4">
        {machine && (
          <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <ServerIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{machine}</span>
          </div>
        )}
        {speed}
        {title && title !== label && (
          <p className="line-clamp-2 text-muted-foreground wrap-anywhere">{title}</p>
        )}
        {disconnected && <p className="text-muted-foreground">{gt`Machine disconnected`}</p>}
        {error && <p role="alert">{gt`Could not load task steps.`}</p>}
        {open && isWork && hasDetails && (
          <>
            <h4 className="text-muted-foreground">{gt`Work updates`}</h4>
            {update && <p className="line-clamp-3 wrap-anywhere">{update}</p>}
          </>
        )}
        {open && steps.length > 0 && (
          <ol className="flex flex-col gap-1 pb-1">
            {steps.map((step, index) => (
              <li key={step.id} className="flex gap-2">
                {!isWork && <span className="tabular-nums">{index + 1}.</span>}
                <span
                  className={
                    isWork
                      ? "line-clamp-2 min-w-0 flex-1 wrap-anywhere"
                      : "min-w-0 flex-1 wrap-anywhere"
                  }
                >
                  {step.text}
                </span>
                <StatusLabel status={step.status} />
              </li>
            ))}
          </ol>
        )}
      </div>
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
        : status === "approval" ||
            status === "user_input" ||
            status === "waiting" ||
            status === "running"
          ? "text-warning-foreground"
          : "text-muted-foreground";
  return <span className={color + " shrink-0 font-medium"}>{m(labels[status])}</span>;
}
