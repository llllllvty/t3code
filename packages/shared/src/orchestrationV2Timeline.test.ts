import { MessageId, NodeId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  createOrchestrationV2TurnItemVisibility,
  isOrchestrationV2TurnItemVisible,
  looksLikeInterimNarration,
  sharedForkBoundary,
  sharedForkExchanges,
  sharedForkSyncSummary,
} from "./orchestrationV2Timeline.ts";

const runId = RunId.make("run:timeline-visibility");
const nodeId = NodeId.make("node:timeline-visibility");
const otherRunId = RunId.make("run:timeline-visibility:other");
const otherNodeId = NodeId.make("node:timeline-visibility:other");
type VisibilityInput = Parameters<typeof createOrchestrationV2TurnItemVisibility>[0];

const ordinaryStatuses = [
  "preparing",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
] as const;

describe.each([
  ["point", isOrchestrationV2TurnItemVisible],
  [
    "indexed",
    (input: Parameters<typeof isOrchestrationV2TurnItemVisible>[0]) =>
      createOrchestrationV2TurnItemVisibility(input)(input.item),
  ],
] as const)("%s timeline visibility", (_, isVisible) => {
  it("hides unpaired interruption results from superseded attempts", () => {
    expect(
      isVisible({
        item: { type: "run_interrupt_result", runId, nodeId },
        runs: [{ id: runId, status: "running" }],
        attempts: [{ runId, rootNodeId: nodeId, status: "superseded" }],
        items: [{ type: "run_interrupt_result", runId, nodeId }],
      }),
    ).toBe(false);
  });

  it.each([
    { status: "running", visible: true },
    { status: "rolled_back", visible: false },
  ] as const)(
    "keeps paired superseded results unless the run is rolled back ($status)",
    ({ status, visible }) => {
      expect(
        isVisible({
          item: { type: "run_interrupt_result", runId, nodeId },
          runs: [{ id: runId, status }],
          attempts: [{ runId, rootNodeId: nodeId, status: "superseded" }],
          items: [
            { type: "run_interrupt_request", runId, nodeId },
            { type: "run_interrupt_result", runId, nodeId },
          ],
        }),
      ).toBe(visible);
    },
  );

  it("keeps interruption results from terminal attempts without a request", () => {
    expect(
      isVisible({
        item: { type: "run_interrupt_result", runId, nodeId },
        runs: [{ id: runId, status: "interrupted" }],
        attempts: [{ runId, rootNodeId: nodeId, status: "interrupted" }],
        items: [{ type: "run_interrupt_result", runId, nodeId }],
      }),
    ).toBe(true);
  });

  it.each<{
    status: VisibilityInput["runs"][number]["status"];
    startedAt?: string;
    hidden: string[];
  }>([
    ...ordinaryStatuses.map((status) => ({ status, hidden: [] })),
    { status: "queued", hidden: ["queued"] },
    { status: "cancelled", hidden: ["queued"] },
    { status: "cancelled", startedAt: "2026-11-23T06:11:54.535Z", hidden: [] },
    {
      status: "rolled_back",
      hidden: ["queued", "start", "steer", "promoted", "legacy", "assistant", "request", "result"],
    },
  ])(
    "keeps the correct transcript rows for $status runs (started $startedAt)",
    ({ status, startedAt, hidden }) => {
      const rows = [
        { id: "queued", type: "user_message", inputIntent: "queued_turn", runId, nodeId },
        { id: "start", type: "user_message", inputIntent: "turn_start", runId, nodeId },
        { id: "steer", type: "user_message", inputIntent: "steer", runId, nodeId },
        {
          id: "promoted",
          type: "user_message",
          inputIntent: "promoted_queued_to_steer",
          runId,
          nodeId,
        },
        { id: "legacy", type: "user_message", runId, nodeId },
        { id: "assistant", type: "assistant_message", inputIntent: "queued_turn", runId, nodeId },
        { id: "request", type: "run_interrupt_request", runId, nodeId },
        { id: "result", type: "run_interrupt_result", runId, nodeId },
        { id: "null", type: "user_message", inputIntent: "queued_turn", runId: null, nodeId },
        {
          id: "missing",
          type: "user_message",
          inputIntent: "queued_turn",
          runId: otherRunId,
          nodeId,
        },
      ] satisfies ReadonlyArray<VisibilityInput["items"][number] & { id: string }>;
      const input = {
        runs: [
          {
            id: runId,
            status,
            ...(startedAt === undefined ? {} : { startedAt: DateTime.makeUnsafe(startedAt) }),
          },
        ],
        attempts: [],
        items: rows,
      } satisfies VisibilityInput;
      expect(rows.filter((item) => isVisible({ ...input, item })).map((item) => item.id)).toEqual(
        [
          "queued",
          "start",
          "steer",
          "promoted",
          "legacy",
          "assistant",
          "request",
          "result",
          "null",
          "missing",
        ].filter((id) => !hidden.some((hiddenId) => hiddenId === id)),
      );
    },
  );

  it.each([
    { name: "unpaired", runId, nodeId, requests: [], visible: false },
    { name: "other run", runId: otherRunId, nodeId, requests: [], visible: true },
    {
      name: "unknown root",
      runId,
      nodeId: NodeId.make("node:unknown"),
      requests: [],
      visible: true,
    },
    { name: "other request", runId, nodeId, requests: [otherRunId], visible: false },
    { name: "paired request", runId, nodeId, requests: [runId], visible: true },
  ] satisfies ReadonlyArray<{
    name: string;
    runId: VisibilityInput["items"][number]["runId"];
    nodeId: VisibilityInput["items"][number]["nodeId"];
    requests: VisibilityInput["items"][number]["runId"][];
    visible: boolean;
  }>)("matches superseded roots and requests for $name results", (row) => {
    const item = { type: "run_interrupt_result", runId: row.runId, nodeId: row.nodeId } as const;
    const requests = row.requests.map((requestRunId) => ({
      type: "run_interrupt_request" as const,
      runId: requestRunId,
      nodeId: otherNodeId,
    }));
    for (const items of [
      [...requests, item],
      [item, ...requests],
    ]) {
      expect(
        isVisible({
          item,
          runs: [],
          attempts: [
            { runId, rootNodeId: nodeId, status: "superseded" },
            { runId, rootNodeId: otherNodeId, status: "superseded" },
          ],
          items,
        }),
      ).toBe(row.visible);
    }
  });
});

describe("looksLikeInterimNarration", () => {
  it.each([
    ["Let me check the changed files.", true],
    ["I'm still running the build.", true],
    ["Let me know if you want changes.", false],
    ["Let me summarise: the build passes.", false],
    ["No files were changed.", false],
  ])("%j is narration: %s", (text, expected) => {
    expect(looksLikeInterimNarration(text)).toBe(expected);
  });
});

describe("shared forks", () => {
  const rootThreadId = ThreadId.make("original");
  const groupId = ThreadId.make("shared");
  const source = { rootThreadId, parentThreadId: null, relationshipToParent: null };
  const member = { ...source, sharedFork: { groupId, afterOrdinal: 2 } };
  const child = {
    ...source,
    parentThreadId: rootThreadId,
    relationshipToParent: "fork" as const,
    sharedFork: { groupId, afterOrdinal: 0, parentThroughOrdinal: 4 },
  };
  it("excludes independent forks and unrelated shared groups", () => {
    expect(sharedForkBoundary(source, member, rootThreadId)).toBeNull();
    expect(sharedForkBoundary(child, source, rootThreadId)).toBeNull();
    expect(
      sharedForkBoundary(
        child,
        { ...member, sharedFork: { groupId: rootThreadId, afterOrdinal: 0 } },
        rootThreadId,
      ),
    ).toBeNull();
  });
  it("skips inherited turns but includes the child's first reply", () => {
    expect(sharedForkBoundary(child, member, rootThreadId)).toBe(4);
    expect(sharedForkBoundary(member, child, groupId)).toBe(0);
  });
  it("passes only a completed user question and final answer", () => {
    const userMessageId = MessageId.make("question");
    const run = { id: runId, ordinal: 3, userMessageId, status: "completed" as const };
    const base = {
      threadId: rootThreadId,
      runId,
      nodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed" as const,
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.nowUnsafe(),
    };
    const question = {
      ...base,
      id: TurnItemId.make("q"),
      type: "user_message" as const,
      messageId: userMessageId,
      createdBy: "user" as const,
      creationSource: "web" as const,
      inputIntent: "turn_start" as const,
      text: "Hello",
      attachments: [],
    };
    const answer = {
      ...base,
      id: TurnItemId.make("a"),
      type: "assistant_message" as const,
      messageId: MessageId.make("answer"),
      text: "World",
      streaming: false,
    };
    expect(
      sharedForkExchanges(
        [run],
        [question, answer, { ...answer, delivery: "async", text: "later" }],
        2,
      ),
    ).toEqual([{ runId, question: "Hello", answer: "World" }]);
    expect(
      sharedForkExchanges([run], [{ ...question, textOmitted: true, text: "" }, answer], 2, [
        { id: userMessageId, text: "Restored" },
      ]),
    ).toEqual([{ runId, question: "Restored", answer: "World" }]);
    expect(sharedForkExchanges([run], [question, answer], 3)).toEqual([]);
    expect(sharedForkExchanges([{ ...run, status: "running" }], [question, answer], 2)).toEqual([]);
    expect(sharedForkExchanges([run], [question, { ...answer, streaming: true }], 2)).toEqual([]);
    expect(sharedForkExchanges([run], [question, { ...answer, phase: "commentary" }], 2)).toEqual(
      [],
    );
    expect(sharedForkExchanges([run], [{ ...question, createdBy: "agent" }, answer], 2)).toEqual(
      [],
    );
  });
});

it("scopes failed delivery to outstanding replies and clears it on retry", () => {
  const first = ThreadId.make("first");
  const second = ThreadId.make("second");
  const outstanding = [
    { threadId: first, runId },
    { threadId: second, runId: otherRunId },
  ];
  const failed = { ordinal: 2, status: "failed" as const, sharedForkRunIds: [runId] };
  expect(sharedForkSyncSummary([failed], outstanding)).toEqual([
    { threadId: first, pending: 1, failed: true },
    { threadId: second, pending: 1, failed: false },
  ]);
  expect(
    sharedForkSyncSummary([{ ...failed, ordinal: 3, status: "running" }, failed], outstanding)[0]
      ?.failed,
  ).toBe(false);
  expect(
    sharedForkSyncSummary([{ ...failed, status: "rolled_back" }], outstanding)[0]?.failed,
  ).toBe(false);
  expect(sharedForkSyncSummary([failed], [])).toEqual([]);
  const skipped = { ordinal: 3, status: "completed" as const, sharedForkSummaryFailedIds: [runId] };
  expect(sharedForkSyncSummary([skipped], outstanding)[0]?.failed).toBe(true);
  expect(
    sharedForkSyncSummary([skipped], outstanding, { ready: new Set([runId]), failed: new Set() }),
  ).toEqual([
    { threadId: first, pending: 1, failed: false },
    { threadId: second, pending: 1, failed: false, summarizing: true },
  ]);
  expect(
    sharedForkSyncSummary([], outstanding, { ready: new Set(), failed: new Set([runId]) })[0]
      ?.failed,
  ).toBe(true);
  expect(
    sharedForkSyncSummary([skipped, { ...failed, ordinal: 4, status: "running" }], outstanding)[0]
      ?.failed,
  ).toBe(false);
});
