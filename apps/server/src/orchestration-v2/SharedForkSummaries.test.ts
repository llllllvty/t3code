import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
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
      ).pipe(
        Effect.provide(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, KeyValueStore.layerMemory),
        ),
      );
      const send = () => service.prepare(thread, [pair]);
      const inspect = () => service.prepare(thread, [pair], "inspect");
      expect(yield* inspect()).toEqual({ updates: [], skipped: [] });
      yield* service.awaitIdle;
      expect(calls).toBe(0);
      expect(yield* service.prepare(thread, [pair], "backfill")).toEqual({
        updates: [],
        skipped: [],
      });
      yield* service.awaitIdle;
      expect((yield* inspect()).skipped).toEqual([pair.runId]);
      yield* service.prepare(thread, [pair], "backfill");
      yield* service.awaitIdle;
      expect(calls).toBe(1);
      yield* service.awaitIdle;
      expect(yield* send()).toEqual({ updates: [], skipped: [pair.runId] });
      yield* service.awaitIdle;
      const ready = yield* inspect();
      expect(ready.updates).toEqual([{ threadId: groupId, runId: pair.runId, summary: "cached" }]);
      expect(yield* send()).toEqual(ready);
      expect(calls).toBe(2);
    }).pipe(Effect.scoped),
);
