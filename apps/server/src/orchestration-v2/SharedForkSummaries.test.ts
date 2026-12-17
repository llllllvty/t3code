import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as FileSystem from "effect/FileSystem";
import { it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import { expect } from "vite-plus/test";
import { needsBackfill } from "./SharedForkSummaryWorker.ts";
import { make, summaryModel } from "./SharedForkSummaries.ts";

const testServices = Layer.mergeAll(
  FileSystem.layerNoop({ makeTempDirectoryScoped: () => Effect.succeed("test-summary") }),
  NodeCrypto.layer,
  KeyValueStore.layerMemory,
);

const groupId = ThreadId.make("group");
const thread = {
  projectId: ProjectId.make("project"),
  lineage: {
    parentThreadId: null,
    rootThreadId: groupId,
    relationshipToParent: null,
    sharedFork: { groupId, afterOrdinal: 0 },
  },
};
const pair = {
  threadId: groupId,
  runId: RunId.make("run"),
  question: "question",
  answer: "answer",
};
const model = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5");
const settings = { ...DEFAULT_SERVER_SETTINGS, sharedForkSummaryModel: model };

it("respects per-group full text and model overrides", () => {
  expect(
    summaryModel({ ...settings, sharedForkSummaryOverrides: { [groupId]: "original" } }, groupId),
  ).toBeNull();
  expect(
    summaryModel(
      { ...DEFAULT_SERVER_SETTINGS, sharedForkSummaryOverrides: { [groupId]: model } },
      groupId,
    ),
  ).toEqual(model);
});

it("only backfills when the effective group model changes or starts", () => {
  expect(needsBackfill(undefined, settings, groupId)).toBe(true);
  expect(needsBackfill(settings, settings, groupId)).toBe(false);
  const changed = { ...settings, sharedForkSummaryModel: { ...model, model: "other" } };
  expect(needsBackfill(settings, changed, groupId)).toBe(true);
  expect(
    needsBackfill(
      settings,
      { ...changed, sharedForkSummaryOverrides: { [groupId]: model } },
      groupId,
    ),
  ).toBe(false);
  expect(needsBackfill(settings, DEFAULT_SERVER_SETTINGS, groupId)).toBe(false);
});

it.effect(
  "keeps failed exchanges pending, retries without sending raw text, and reuses the result",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      const service = yield* make(Effect.succeed(settings), () =>
        Effect.sync(() => ({ summary: ++calls === 1 ? "" : "cached" })),
      ).pipe(Effect.provide(testServices));
      const send = () => service.prepare(thread, [pair]);
      const inspect = () => service.prepare(thread, [pair], "inspect");
      expect(yield* inspect()).toEqual({ updates: [], skipped: [] });
      yield* service.awaitIdle;
      expect(calls).toBe(0);
      expect(yield* service.prepare(thread, [pair], "backfill")).toEqual({
        updates: [],
        skipped: [],
      });
      yield* TestClock.adjust("2 seconds");
      yield* service.prepare(thread, [pair], "backfill");
      expect((yield* send()).updates).toEqual([]);
      yield* TestClock.adjust("10 seconds");
      yield* service.awaitIdle;
      const ready = yield* inspect();
      expect(ready.updates).toEqual([{ threadId: groupId, runId: pair.runId, summary: "cached" }]);
      expect(yield* send()).toEqual(ready);
      expect(calls).toBe(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "syncs each idle recipient locally and keeps unsent replies across restarts without generating a turn",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      const create = () =>
        make(Effect.succeed(DEFAULT_SERVER_SETTINGS), () =>
          Effect.sync(() => ({ summary: String(++calls) })),
        );
      const recipient = { ...thread, id: ThreadId.make("receiver") };
      const other = { ...thread, id: ThreadId.make("other") };
      const busy = [{ ordinal: 1, status: "running" as const }];
      const service = yield* create();
      for (const status of ["queued", "preparing", "starting", "running", "waiting"] as const) {
        expect(yield* service.inspect(recipient, [{ ordinal: 1, status }], [pair])).toEqual([
          { threadId: groupId, pending: 1, failed: false },
        ]);
      }
      yield* service.syncLocal(recipient, [{ status: "interrupted" }], [pair]);
      const restarted = yield* create();
      expect(yield* restarted.inspect(recipient, busy, [pair])).toEqual([]);
      expect(yield* restarted.inspect(other, busy, [pair])).toHaveLength(1);
      expect(yield* restarted.inspect(other, [], [pair])).toEqual([]);
      const failed = [{ ordinal: 2, status: "failed" as const, sharedForkRunIds: [pair.runId] }];
      expect(yield* restarted.inspect(recipient, failed, [pair])).toEqual([]);
      expect((yield* restarted.prepare(recipient, [pair])).updates).toEqual([pair]);
      yield* restarted.syncLocal(recipient, [], []);
      expect(yield* restarted.inspect(recipient, busy, [pair])).toHaveLength(1);
      yield* restarted.awaitIdle;
      expect(calls).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(testServices)),
);

it.effect("only reports a local sync once the selected summary exists and reuses it on send", () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* make(Effect.succeed(settings), () =>
      Effect.sync(() => ({ summary: ++calls === 1 ? "" : "cached" })),
    );
    const recipient = { ...thread, id: ThreadId.make("receiver") };
    const inspect = () => service.inspect(recipient, [], [pair]);
    expect((yield* inspect())[0]?.summarizing).toBe(true);
    yield* service.prepare(recipient, [pair], "backfill");
    yield* TestClock.adjust("2 seconds");
    expect((yield* inspect())[0]?.summarizing).toBe(true);
    yield* TestClock.adjust("10 seconds");
    yield* service.awaitIdle;
    expect(yield* inspect()).toEqual([]);
    expect((yield* service.prepare(recipient, [pair])).updates).toEqual([
      { threadId: groupId, runId: pair.runId, summary: "cached" },
    ]);
    expect(calls).toBe(2);
  }).pipe(Effect.scoped, Effect.provide(testServices)),
);

it.effect(
  "stops after three retries across restarts and only retries the requested failure once per click",
  () =>
    Effect.gen(function* () {
      let calls = 0;
      const create = () =>
        make(Effect.succeed(settings), () =>
          Effect.gen(function* () {
            calls++;
            if (calls === 5) yield* Effect.sleep("1 second");
            return { summary: calls === 6 ? "recovered" : "" };
          }),
        );
      const service = yield* create();
      const recipient = { ...thread, id: ThreadId.make("receiver") };
      yield* service.prepare(thread, [pair], "backfill");
      yield* TestClock.adjust("1 minute");
      yield* service.awaitIdle;
      expect(calls).toBe(4);
      const restarted = yield* create();
      yield* restarted.prepare(thread, [pair], "backfill");
      const blocked = yield* restarted.prepare(thread, [pair]);
      expect(blocked.updates).toEqual([]);
      expect(blocked.skipped).toEqual([pair.runId]);
      expect(yield* restarted.inspect(recipient, [], [pair])).toEqual([
        {
          threadId: groupId,
          pending: 1,
          total: 1,
          failed: true,
          failures: [
            {
              runId: pair.runId,
              index: 1,
              retries: 3,
              retrying: false,
              reason: "The model returned an empty summary.",
            },
          ],
        },
      ]);
      yield* restarted.awaitIdle;
      expect(calls).toBe(4);
      yield* restarted.prepare(thread, [pair], "manual");
      yield* TestClock.adjust("500 millis");
      yield* restarted.prepare(thread, [pair], "manual");
      yield* TestClock.adjust("2 minutes");
      yield* restarted.awaitIdle;
      expect(calls).toBe(5);
      yield* restarted.prepare(thread, [pair], "manual");
      yield* restarted.awaitIdle;
      expect(yield* restarted.inspect(recipient, [], [pair])).toEqual([]);
      yield* restarted.prepare(thread, [pair], "manual");
      yield* restarted.awaitIdle;
      expect(calls).toBe(6);
    }).pipe(Effect.scoped, Effect.provide(testServices)),
);
