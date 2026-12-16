import { T, useGT } from "gt-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { Link2Icon, PencilIcon } from "lucide-react";
import { useEnvironmentScope } from "../../state/session";
import { ThreadRenameInput, useThreadRename } from "../ThreadRename";
import {
  AuthOrchestrationOperateScope,
  isListedThreadLineage,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { useQuietThreadShells } from "../../state/entities";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { cn } from "~/lib/utils";

export function ForkNavigation({
  environmentId,
  threadId,
  onOpen,
  compact,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onOpen: (id: ThreadId) => void;
  compact: boolean;
}) {
  const rename = useThreadRename();
  const canRename = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const threads = useQuietThreadShells();
  const current = threads.find((t) => t.environmentId === environmentId && t.id === threadId);
  const root = current?.lineage.rootThreadId;
  const family =
    current && isListedThreadLineage(current.lineage)
      ? threads.filter(
          (t) =>
            t.environmentId === environmentId &&
            t.projectId === current.projectId &&
            !t.archivedAt &&
            !t.deletedAt &&
            t.lineage.rootThreadId === root &&
            isListedThreadLineage(t.lineage) &&
            (t.id === root || t.lineage.relationshipToParent === "fork"),
        )
      : [];
  useOpenThreadFamily(
    scopeThreadRef(environmentId, threadId),
    family.length > 1 ||
      !!current?.lineage.sharedFork ||
      current?.lineage.relationshipToParent === "fork",
  );
  if (!current || family.length < 2) return null;
  return (
    <ForkList
      current={current}
      family={family}
      rename={rename}
      canRename={canRename}
      compact={compact}
      onOpen={onOpen}
    />
  );
}

type ForkEntry = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "title"
  | "lineage"
  | "createdAt"
  | "updatedAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "runtime"
  | "latestRun"
>;

export function ForkList({
  current,
  family,
  rename,
  canRename,
  compact,
  onOpen,
}: {
  current: ForkEntry;
  family: readonly ForkEntry[];
  rename: ReturnType<typeof useThreadRename>;
  canRename: boolean;
  compact: boolean;
  onOpen: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const { environmentId, id: threadId } = current;
  const root = current.lineage.rootThreadId;
  const original = family.find((t) => t.id === root);
  const forks = family
    .filter((t) => t !== original)
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  function row(t: ForkEntry) {
    const linked =
      current?.lineage.sharedFork &&
      t.lineage.sharedFork?.groupId === current.lineage.sharedFork.groupId;
    const status =
      t.hasPendingApprovals || t.hasPendingUserInput
        ? "waiting"
        : (t.runtime?.status ?? t.latestRun?.status ?? "idle");
    const ref = scopeThreadRef(environmentId, t.id);
    const selected = t.id === threadId;
    const editing = rename.renamingThreadKey === scopedThreadKey(ref);
    return (
      <div
        key={t.id}
        className={cn(
          "relative flex h-14 min-w-0 items-center rounded-md border-l-4 px-2",
          selected
            ? "border-info bg-info/15 text-info-foreground"
            : "border-transparent hover:bg-muted",
        )}
      >
        {editing ? (
          <ThreadRenameInput
            title={rename.renamingTitle}
            onTitleChange={rename.setRenamingTitle}
            onCommit={() => rename.commitThreadRename(ref, rename.renamingTitle)}
            onCancel={rename.cancelThreadRename}
          />
        ) : (
          <>
            <SharedTooltipTrigger
              label={t.title}
              render={
                <button
                  type="button"
                  aria-current={selected ? "page" : undefined}
                  onClick={() => onOpen(t.id)}
                  aria-label={t.title}
                  className="w-full min-w-0 text-left after:absolute after:inset-0"
                />
              }
            >
              <span className="block truncate pr-6 text-sm font-medium" dir="auto">
                {t.title}
              </span>
              <span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full bg-muted-foreground/50",
                    status === "completed" && "bg-success",
                    (status === "running" || status === "waiting") && "bg-warning",
                    status === "failed" && "bg-error",
                  )}
                />
                <span
                  className={cn(
                    "truncate capitalize",
                    status === "completed" && "font-medium text-success-foreground",
                    status === "running" && "font-medium text-warning-foreground",
                  )}
                >
                  {status}
                </span>
                {linked && <Link2Icon className="size-3.5 shrink-0" aria-label={gt`Linked`} />}
                <time className="ml-auto shrink-0 tabular-nums" dateTime={t.updatedAt}>
                  {new Date(t.updatedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                    hourCycle: "h23",
                  })}
                </time>
              </span>
            </SharedTooltipTrigger>
            {canRename && (
              <button
                type="button"
                className="absolute right-1 top-1 flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
                aria-label={gt`Rename ${{ title: t.title }}`}
                onClick={() => rename.startThreadRename(ref, t.title)}
              >
                <PencilIcon className="size-3.5" />
              </button>
            )}
          </>
        )}
      </div>
    );
  }
  function group(label: string, rows: ForkEntry[]) {
    return (
      <section className="mt-2 border-t pt-2">
        <h3 className="flex justify-between px-2 pb-1 font-medium text-muted-foreground">
          {label}
          <span>{rows.length}</span>
        </h3>
        {rows.map(row)}
      </section>
    );
  }
  const list = (
    <nav aria-label={gt`Conversation forks`} className="min-h-0 overflow-y-auto p-2 text-xs">
      {original && (
        <>
          <h3 className="px-2 pb-1 text-muted-foreground">
            <T>Original</T>
          </h3>
          {row(original)}
        </>
      )}
      {group(
        gt`Shared Forks`,
        forks.filter((t) => t.lineage.sharedFork?.parentThroughOrdinal !== undefined),
      )}
      {group(
        gt`Independent Forks`,
        forks.filter((t) => t.lineage.sharedFork?.parentThroughOrdinal === undefined),
      )}
    </nav>
  );
  return compact ? (
    <details key={root} className="max-h-[40%] shrink-0 overflow-y-auto border-b text-xs">
      <summary className="truncate cursor-pointer px-4 py-2">
        {gt`Forks · ${{ count: forks.length }} · ${{ title: current.title }}`}
      </summary>
      {list}
    </details>
  ) : (
    <aside className="flex w-52 shrink-0 flex-col border-r bg-sidebar/40">
      <h2 className="drag-region flex h-[var(--workspace-topbar-height)] shrink-0 items-center border-b px-4 text-sm font-medium">
        {gt`Forks · ${{ count: forks.length }}`}
      </h2>
      {list}
    </aside>
  );
}
