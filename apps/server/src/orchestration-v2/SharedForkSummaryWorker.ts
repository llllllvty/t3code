import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as FiberMap from "effect/FiberMap";
import type { RunId, ServerSettings, ThreadId } from "@t3tools/contracts";
import { sharedForkExchanges } from "@t3tools/shared/orchestrationV2Timeline";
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
        if (!next.sharedForkSummaryModel && !Object.keys(next.sharedForkSummaryOverrides).length)
          return;
        const active = yield* store.listActiveThreads();
        for (const entry of active) {
          const group = entry.lineage.sharedFork?.groupId;
          if (!group || !needsBackfill(before, next, group)) continue;
          yield* Effect.gen(function* () {
            const { thread, runs } = yield* store.getThreadRecords(entry.id, ["runs"]);
            if (
              thread.archivedAt ||
              thread.deletedAt ||
              thread.lineage.sharedFork?.groupId !== group
            )
              return;
            const pairs = yield* store.getSharedForkUpdates(thread, runs);
            yield* summaries.prepare(thread, pairs, "backfill");
          }).pipe(
            Effect.catch(() =>
              Effect.logWarning("Could not backfill shared fork", { threadId: entry.id }),
            ),
          );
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
        if (event.type !== "run.updated" || event.payload.status !== "completed")
          return Effect.void;
        const run = event.payload;
        const threadId = event.threadId;
        return FiberMap.run(
          jobs,
          run.id,
          Effect.gen(function* () {
            const preferences = yield* settings.getSettings;
            if (
              !preferences.sharedForkSummaryModel &&
              !Object.keys(preferences.sharedForkSummaryOverrides).length
            )
              return;
            const { thread } = yield* store.getThreadRecords(threadId, []);
            const link = thread.lineage.sharedFork;
            if (
              !link ||
              thread.deletedAt ||
              thread.archivedAt ||
              run.ordinal <= link.afterOrdinal ||
              !summaryModel(preferences, link.groupId)
            )
              return;
            const { turnItems } = yield* store.getThreadRecords(threadId, ["turnItems"], {
              turnItemRunIds: [run.id],
              turnItemTypes: ["user_message", "assistant_message"],
            });
            const pairs = sharedForkExchanges([run], turnItems, link.afterOrdinal);
            const result = yield* summaries.prepare(
              thread,
              pairs.map((pair) => ({ ...pair, threadId })),
            );
            if (result.skipped.length)
              yield* Effect.logWarning("Shared fork summary pending", { threadId, runId: run.id });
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
