import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FiberMap from "effect/FiberMap";
import type { RunId, ServerSettings, ThreadId } from "@t3tools/contracts";
import { isActiveRun } from "./CommandPolicy.ts";
import { forkParked } from "../serverActivation.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { SharedForkSummaries, summaryModel } from "./SharedForkSummaries.ts";
import { ServerSettingsService } from "../serverSettings.ts";

export function needsBackfill(
  previous: ServerSettings | undefined,
  next: ServerSettings,
  group: ThreadId,
) {
  const model = summaryModel(next, group);
  return !!model && (!previous || !Equal.equals(model, summaryModel(previous, group)));
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const store = yield* ProjectionStoreV2;
    const summaries = yield* SharedForkSummaries;
    const settings = yield* ServerSettingsService;
    const refresh = Effect.fn("SharedForkSummaryWorker.refresh")(
      function* (id: ThreadId, group: ThreadId, summarize?: "all" | { runId: RunId }) {
        const { thread, runs } = yield* store.getThreadRecords(id, ["runs"]);
        if (thread.archivedAt || thread.deletedAt || thread.lineage.sharedFork?.groupId !== group)
          return;
        const pairs = yield* store.getSharedForkUpdates(thread, runs);
        // An idle transition only syncs local references. A new reply may generate its
        // own summary, never regenerate older replies just because a peer went idle.
        if (summarize) {
          const source =
            summarize === "all" ? pairs : pairs.filter((pair) => pair.runId === summarize.runId);
          yield* summaries.prepare(thread, source, "backfill");
        }
        yield* summaries.syncLocal(thread, runs, pairs);
      },
      (effect, id) =>
        effect.pipe(
          Effect.catch(() => Effect.logWarning("Could not sync shared fork", { threadId: id })),
        ),
    );
    // Subscribe before reading settings so a change during startup cannot get lost.
    const changes = yield* settings.subscribeChanges;
    let previous: ServerSettings | undefined;
    const backfill = Effect.fn("SharedForkSummaryWorker.backfill")(
      function* (next: ServerSettings) {
        if (
          previous &&
          Equal.equals(previous.sharedForkSummaryModel, next.sharedForkSummaryModel) &&
          Equal.equals(previous.sharedForkSummaryOverrides, next.sharedForkSummaryOverrides)
        )
          return;
        const before = previous;
        previous = next;
        for (const entry of yield* store.listActiveThreads()) {
          const group = entry.lineage.sharedFork?.groupId;
          if (!group) continue;
          const generate = needsBackfill(before, next, group);
          if (!before || generate) yield* refresh(entry.id, group, generate ? "all" : undefined);
        }
      },
      Effect.catch(() => Effect.logWarning("Could not list shared forks for backfill")),
    );
    yield* forkParked(
      Effect.gen(function* () {
        yield* settings.getSettings.pipe(
          Effect.flatMap(backfill),
          Effect.catch(() => Effect.logWarning("Could not load shared fork settings")),
        );
        yield* Stream.runForEach(changes, backfill);
      }),
    );
    const jobs = yield* FiberMap.make<RunId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (
          event.type !== "run.updated" ||
          isActiveRun(event.payload) ||
          event.payload.status === "queued"
        )
          return Effect.void;
        const run = event.payload;
        const threadId = event.threadId;
        return FiberMap.run(
          jobs,
          run.id,
          Effect.gen(function* () {
            const { thread } = yield* store.getThreadRecords(threadId, []);
            const link = thread.lineage.sharedFork;
            if (!link || thread.deletedAt || thread.archivedAt) return;
            // Even a cancelled turn can leave this recipient idle with new incoming replies.
            yield* refresh(threadId, link.groupId);
            if (run.status !== "completed" || run.ordinal <= link.afterOrdinal) return;
            for (const peer of yield* store.listActiveThreads(thread.projectId)) {
              if (peer.id !== threadId && peer.lineage.sharedFork?.groupId === link.groupId)
                yield* refresh(peer.id, link.groupId, { runId: run.id });
            }
          }).pipe(
            Effect.catch(() =>
              Effect.logWarning("Could not prepare shared fork summary", {
                threadId,
                runId: run.id,
              }),
            ),
          ),
          { onlyIfMissing: true },
        );
      }),
    );
  }),
);
