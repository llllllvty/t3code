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
  const ref = scopeThreadRef(environmentId, threadId);
  const projection = useThreadProjection(ref)?.projection;
  const error = useThreadError(ref);
  const pairs = projection
    ? sharedForkExchanges(projection.runs, projection.turnItems, afterOrdinal, projection.messages)
    : [];
  return (
    <section className="space-y-2 border-t py-2">
      <h4 className="truncate font-medium">{title}</h4>
      {error && <p role="alert">Could not load shared replies.</p>}
      {!error && pairs.length === 0 && (
        <p className="text-muted-foreground">
          {projection ? "Waiting for a completed reply." : "Loading shared replies…"}
        </p>
      )}
      {pairs.toReversed().map(({ runId, question, answer }) => (
        <div key={runId} className="space-y-1 whitespace-pre-wrap wrap-anywhere">
          <p className="text-muted-foreground">{question || "Attachment"}</p>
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
  if (peers.length === 0) return null;
  return (
    <details open className="mx-2 mb-1 rounded-xl border bg-background px-3 text-xs">
      <summary className="cursor-pointer py-2 font-medium">
        Shared Fork · {peers.length} linked {peers.length === 1 ? "chat" : "chats"}
      </summary>
      <div className="max-h-40 overflow-y-auto">
        <p className="pb-2 text-muted-foreground">
          New replies are included with your next message.
        </p>
        {peers}
      </div>
    </details>
  );
}
