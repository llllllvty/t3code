import type { ReactNode } from "react";
import { T, useGT } from "gt-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OrchestrationV2AppThread, ThreadId } from "@t3tools/contracts";
import { sharedForkBoundary, sharedForkExchanges } from "@t3tools/shared/orchestrationV2Timeline";
import { useThreadProjection, useThreadError, useQuietThreadShells } from "../../state/entities";

type Thread = Pick<OrchestrationV2AppThread, "id" | "projectId" | "lineage">;

function PeerReplies({
  environmentId,
  threadId,
  title,
  afterOrdinal,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  title: string;
  afterOrdinal: number;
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
      <h4 className="truncate font-medium">{title}</h4>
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
          />,
        ];
  });
  return <SharedForkDisclosure peers={peers} />;
}

export function SharedForkDisclosure({ peers }: { peers: readonly ReactNode[] }) {
  const gt = useGT();
  if (peers.length === 0) return null;
  return (
    <details className="bg-background px-2 pb-1 text-xs">
      <summary className="w-fit cursor-pointer rounded-md px-2 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
        {peers.length === 1
          ? gt`Shared Fork · 1 linked chat`
          : gt`Shared Fork · ${{ count: peers.length }} linked chats`}
      </summary>
      <div className="mt-1 max-h-40 overflow-y-auto rounded-lg border bg-background px-3 pt-2">
        <p className="pb-2 text-muted-foreground">
          <T>New replies are included with your next message.</T>
        </p>
        {peers}
      </div>
    </details>
  );
}
