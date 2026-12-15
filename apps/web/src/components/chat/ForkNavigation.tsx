import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isListedThreadLineage, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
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
  if (family.length < 2) return null;
  const original = family.find((t) => t.id === root);
  const forks = family
    .filter((t) => t !== original)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  function row(t: EnvironmentThreadShell) {
    const linked =
      current?.lineage.sharedFork &&
      t.lineage.sharedFork?.groupId === current.lineage.sharedFork.groupId;
    const status =
      t.hasPendingApprovals || t.hasPendingUserInput
        ? "waiting"
        : (t.runtime?.status ?? t.latestRun?.status ?? "idle");
    return (
      <button
        key={t.id}
        type="button"
        aria-current={t.id === threadId ? "page" : undefined}
        onClick={() => onOpen(t.id)}
        title={t.title}
        className={cn(
          "block w-full rounded-lg px-2 py-1.5 text-left hover:bg-muted",
          t.id === threadId && "bg-accent text-accent-foreground",
        )}
      >
        <span className="block truncate text-[13px] font-medium" dir="auto">
          {t.title}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            className={cn(
              "size-1.5 rounded-full bg-muted-foreground/50",
              status === "running" && "bg-blue-500",
              status === "waiting" && "bg-amber-500",
              status === "failed" && "bg-red-500",
            )}
          />
          <span className="capitalize">{status}</span>
          {linked && t.id !== threadId && <span>· Linked</span>}
          <time className="ml-auto" dateTime={t.updatedAt}>
            {new Date(t.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </time>
        </span>
      </button>
    );
  }
  function group(label: string, rows: EnvironmentThreadShell[]) {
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
    <nav aria-label="Conversation forks" className="min-h-0 overflow-y-auto p-2 text-xs">
      {original && (
        <>
          <h3 className="px-2 pb-1 text-muted-foreground">Original</h3>
          {row(original)}
        </>
      )}
      {group(
        "Shared Forks",
        forks.filter((t) => t.lineage.sharedFork?.parentThroughOrdinal !== undefined),
      )}
      {group(
        "Independent Forks",
        forks.filter((t) => t.lineage.sharedFork?.parentThroughOrdinal === undefined),
      )}
    </nav>
  );
  return compact ? (
    <details key={threadId} className="max-h-[40%] shrink-0 overflow-y-auto border-b text-xs">
      <summary className="cursor-pointer px-4 py-2">Forks · {forks.length}</summary>
      {list}
    </details>
  ) : (
    <aside className="flex w-52 shrink-0 flex-col border-r bg-sidebar/40">
      <h2 className="drag-region flex h-[var(--workspace-topbar-height)] shrink-0 items-center border-b px-4 text-sm font-medium">
        Forks · {forks.length}
      </h2>
      {list}
    </aside>
  );
}
