import type { ReactNode } from "react";
import { T, useGT } from "gt-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OrchestrationV2AppThread, ThreadId } from "@t3tools/contracts";
import { sharedForkBoundary, sharedForkExchanges } from "@t3tools/shared/orchestrationV2Timeline";
import { useThreadProjection, useThreadError, useQuietThreadShells } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";

type Thread = Pick<OrchestrationV2AppThread, "id" | "projectId" | "lineage">;

type SyncResult = readonly { threadId: ThreadId; pending: number; failed: boolean }[];

function useForkSync(
  environmentId: EnvironmentId,
  thread: Thread,
  shells: ReturnType<typeof useQuietThreadShells>,
) {
  const groupId = thread.lineage.sharedFork?.groupId;
  // The server checks the full history. Only membership and run transitions invalidate it,
  // not streamed text or changes to an unrelated conversation.
  const revision = JSON.stringify(
    shells
      .filter(
        (peer) =>
          peer.environmentId === environmentId &&
          peer.projectId === thread.projectId &&
          !peer.deletedAt &&
          !peer.archivedAt &&
          peer.lineage.sharedFork?.groupId === groupId,
      )
      .map((peer) => [
        peer.id,
        peer.latestRun?.runId,
        peer.latestRun?.status,
        peer.runtime?.activeRunId,
        peer.runtime?.status,
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
  return useEnvironmentQuery(
    groupId
      ? orchestrationEnvironment.sharedForkSync({
          environmentId,
          input: { threadId: thread.id, revision },
        })
      : null,
  );
}

export function ForkSyncBadge({
  data,
  error,
  peerId,
}: {
  data: SyncResult | null;
  error: string | null;
  peerId?: ThreadId;
}) {
  const gt = useGT();
  const rows = peerId ? data?.filter((row) => row.threadId === peerId) : data;
  const failed = !!error || rows?.some((row) => row.failed);
  const count = rows?.reduce((sum, row) => sum + row.pending, 0) ?? 0;
  const label = failed ? gt`Sync failed` : !data ? gt`Checking…` : count ? gt`Pending` : gt`Synced`;
  const color = failed
    ? "bg-destructive"
    : !data
      ? "bg-muted-foreground"
      : count
        ? "bg-amber-500"
        : "bg-success";
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-2xs font-medium text-muted-foreground">
      <span aria-hidden="true" className={color + " size-1.5 rounded-full"} />
      {label}
    </span>
  );
}

export function LineageForkSync({
  environmentId,
  thread,
  peerId,
}: {
  environmentId: EnvironmentId;
  thread: Thread;
  peerId: ThreadId;
}) {
  const shells = useQuietThreadShells();
  const sync = useForkSync(environmentId, thread, shells);
  return <ForkSyncBadge data={sync.data} error={sync.error} peerId={peerId} />;
}

function PeerReplies({
  environmentId,
  threadId,
  title,
  afterOrdinal,
  sync,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  title: string;
  afterOrdinal: number;
  sync: ReturnType<typeof useForkSync>;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(environmentId, threadId);
  const projection = useThreadProjection(ref)?.projection;
  const error = useThreadError(ref);
  const pairs = projection
    ? sharedForkExchanges(projection.runs, projection.turnItems, afterOrdinal, projection.messages)
    : [];
  return (
    <section className="space-y-2 border-t py-2">
      <div className="flex items-center justify-between gap-2">
        <h4 className="truncate font-medium">{title}</h4>
        <ForkSyncBadge data={sync.data} error={sync.error} peerId={threadId} />
      </div>
      {error && (
        <p role="alert">
          <T>Could not load shared replies.</T>
        </p>
      )}
      {!error && pairs.length === 0 && (
        <p className="text-muted-foreground">
          {projection ? gt`Waiting for a completed reply.` : gt`Loading shared replies…`}
        </p>
      )}
      {pairs.toReversed().map(({ runId, question, answer }) => (
        <div key={runId} className="space-y-1 whitespace-pre-wrap wrap-anywhere">
          <p className="text-muted-foreground">{question || gt`Attachment`}</p>
          <p>{answer}</p>
        </div>
      ))}
    </section>
  );
}

export function SharedForkUpdates({
  environmentId,
  thread,
}: {
  environmentId: EnvironmentId;
  thread: Thread;
}) {
  const shells = useQuietThreadShells();
  const sync = useForkSync(environmentId, thread, shells);
  const peers = shells.flatMap((peer) => {
    if (
      peer.environmentId !== environmentId ||
      peer.id === thread.id ||
      peer.projectId !== thread.projectId ||
      peer.deletedAt ||
      peer.archivedAt
    )
      return [];
    const boundary = sharedForkBoundary(thread.lineage, peer.lineage, peer.id);
    return boundary === null
      ? []
      : [
          <PeerReplies
            key={peer.id}
            environmentId={environmentId}
            threadId={peer.id}
            title={peer.title}
            afterOrdinal={boundary}
            sync={sync}
          />,
        ];
  });
  return (
    <SharedForkDisclosure
      peers={peers}
      sync={<ForkSyncBadge data={sync.data} error={sync.error} />}
    />
  );
}

export function SharedForkDisclosure({
  peers,
  sync,
}: {
  peers: readonly ReactNode[];
  sync?: ReactNode;
}) {
  const gt = useGT();
  if (peers.length === 0) return null;
  return (
    <details className="bg-background px-2 pb-1 text-xs">
      <summary className="w-fit cursor-pointer rounded-md px-2 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
        <span>
          {peers.length === 1
            ? gt`Shared Fork · 1 linked chat`
            : gt`Shared Fork · ${{ count: peers.length }} linked chats`}
        </span>
        {sync && <span className="ml-2">{sync}</span>}
      </summary>
      <div className="mt-1 max-h-40 overflow-y-auto rounded-lg border bg-background px-3 pt-2">
        <p className="pb-2 text-muted-foreground">
          <T>
            New replies are marked synced after your next regular message completes successfully.
          </T>
        </p>
        {peers}
      </div>
    </details>
  );
}
