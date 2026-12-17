import { useState, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { SharedForkModel } from "./SharedForkModel";
import { T, useGT } from "gt-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OrchestrationV2AppThread, ThreadId } from "@t3tools/contracts";
import { sharedForkBoundary, sharedForkExchanges } from "@t3tools/shared/orchestrationV2Timeline";
import { useThreadProjection, useThreadError, useQuietThreadShells } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";

type Thread = Pick<OrchestrationV2AppThread, "id" | "projectId" | "lineage">;

type SyncResult = readonly {
  threadId: ThreadId;
  pending: number;
  failed: boolean;
  summarizing?: boolean;
}[];

function useForkSync(
  environmentId: EnvironmentId,
  thread: Thread,
  shells: ReturnType<typeof useQuietThreadShells>,
) {
  const groupId = thread.lineage.sharedFork?.groupId;
  const settings = useEnvironmentSettings(environmentId);
  const model = groupId
    ? (settings.sharedForkSummaryOverrides[groupId] ?? settings.sharedForkSummaryModel)
    : null;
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
          input: { threadId: thread.id, revision: JSON.stringify([revision, model]) },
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
  const generating = rows?.some((row) => row.summarizing);
  const label = failed
    ? gt`Failed`
    : !data
      ? gt`Checking…`
      : generating
        ? gt`Summarizing`
        : count
          ? gt`Ready`
          : gt`Synced`;
  const color = failed
    ? "bg-destructive"
    : !data
      ? "bg-muted-foreground"
      : generating
        ? "bg-amber-500"
        : count
          ? "bg-blue-500"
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
      controls={
        thread.lineage.sharedFork && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span>
              <T>Group summary model</T>
            </span>
            <SharedForkModel
              environmentId={environmentId}
              projectId={thread.projectId}
              groupId={thread.lineage.sharedFork.groupId}
            />
            <p className="w-full text-muted-foreground">
              <T>
                Background summaries use quota. Changing models also sends outstanding questions and
                final replies to the chosen model. Set the default in Settings → Threads.
              </T>
            </p>
            {sync.data?.some((row) => row.failed) && (
              <p className="text-warning-foreground">
                <T>Unsynced replies will retry on your next regular message.</T>
              </p>
            )}
          </div>
        )
      }
      sync={<ForkSyncBadge data={sync.data} error={sync.error} />}
    />
  );
}

export function SharedForkDisclosure({
  peers,
  sync,
  controls,
}: {
  controls?: ReactNode;
  peers: readonly ReactNode[];
  sync?: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  if (peers.length === 0) return null;
  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group/fork relative isolate rounded-t-xl bg-background px-2 pb-1 pt-1 text-xs before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-7 before:bg-linear-to-t before:from-background before:to-transparent"
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md px-2 py-1 font-medium leading-4 text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon
          aria-hidden
          className="size-3 shrink-0 transition-transform group-open/fork:rotate-90"
        />
        <span>
          {peers.length === 1
            ? gt`Shared Fork · 1 linked chat`
            : gt`Shared Fork · ${{ count: peers.length }} linked chats`}
        </span>
        {sync && <span className="inline-flex items-center leading-4">{sync}</span>}
      </summary>
      <div className="mt-1 max-h-64 overflow-y-auto rounded-lg border bg-background px-3 pt-2">
        <p className="pb-2 text-muted-foreground">
          <T>
            Ready replies are included with your next regular message and marked synced when it
            succeeds.
          </T>
        </p>
        {open && controls}
        {peers}
      </div>
    </details>
  );
}
