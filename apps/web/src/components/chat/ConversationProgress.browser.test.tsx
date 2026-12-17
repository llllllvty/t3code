import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import * as DateTime from "effect/DateTime";
import {
  RunId,
  TurnItemId,
  ThreadId,
  MessageId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { ProgressCard, progressStatus, workUpdates } from "./ConversationProgress";

it("shows a task without adding an empty disclosure or a duplicate title", async () => {
  await using _screen = await render(
    <ProgressCard
      label="Codex"
      title="Review patch"
      machine="Build workstation"
      status="running"
      verbose
      steps={[]}
      error={false}
      onOpen={undefined}
    />,
  );
  expect(document.body.textContent).toContain("Build workstation");
  expect(document.body.textContent?.match(/Review patch/g)).toHaveLength(1);
  expect(document.querySelector("button[aria-expanded]")).toBeNull();
  expect(document.body.textContent).not.toContain("Recent activity");
});

it.each([true, false])(
  "shows delegated status and allows toggling steps with verbose=%s",
  async (verbose) => {
    const onOpen = vi.fn();
    await using _screen = await render(
      <div data-test-progress style={{ width: 224 }}>
        <ProgressCard
          label="Codex"
          status="approval"
          verbose={verbose}
          onOpen={onOpen}
          error={false}
          title={"Implementation " + "远端任务标题".repeat(12)}
          steps={[
            { id: "a", text: "Plan " + "x".repeat(100), status: "completed" },
            { id: "b", text: "Implement", status: "running" },
          ]}
        />
      </div>,
    );
    const panel = document.querySelector<HTMLElement>("[data-test-progress]")!;
    expect(panel.scrollWidth).toBe(panel.clientWidth);
    const title = panel.querySelector("p")!;
    expect(title.scrollHeight).toBeGreaterThan(title.clientHeight);
    expect(getComputedStyle(title).paddingBottom).toBe("0px");
    const content = () => document.body.textContent ?? "";
    expect(content()).toContain("Needs approval");
    expect(content()).toContain("1/2");
    expect(content().includes("Plan ")).toBe(verbose);
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
    );
    expect(content().includes("Plan ")).toBe(!verbose);
    expect(panel.scrollWidth).toBe(panel.clientWidth);
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Open Codex conversation"]')!
        .click(),
    );
    expect(onOpen).toHaveBeenCalledOnce();
  },
);

it("spaces the machine, wrapped title, update and commands evenly in a narrow card", async () => {
  await using screen = await render(
    <div style={{ width: 248 }} className="text-xs">
      <ProgressCard
        label="Codex"
        machine="工作机"
        title="Fix repair and revert, rebuild and test locally"
        status="running"
        verbose
        error={false}
        onOpen={undefined}
        update={"在相同的 Ubuntu 构建环境下，回归测试通过。".repeat(4)}
        steps={[
          { id: "a", text: "Shell command", status: "running" },
          { id: "b", text: "git", status: "completed" },
        ]}
      />
    </div>,
  );
  const panel = screen.container.querySelector("section")!;
  const title = panel.querySelector("p")!;
  const update = panel.querySelector("h4 + p")!;
  expect(update.scrollHeight).toBeGreaterThan(update.clientHeight);
  const rows = [
    title.previousElementSibling!,
    title,
    panel.querySelector("h4")!,
    update,
    ...panel.querySelectorAll("li"),
  ];
  expect(rows).toHaveLength(6);
  const boxes = rows.map((row) => row.getBoundingClientRect());
  for (const [index, box] of boxes.slice(1).entries()) {
    expect(box.top - boxes[index]!.bottom).toBeCloseTo(4);
    expect(box.left).toBeCloseTo(boxes[0]!.left);
  }
});

it("distinguishes child requests, live run changes and terminal outcomes", () => {
  const agent = { status: "running" as const };
  expect(progressStatus(agent, "user_input", "running")).toBe("user_input");
  expect(progressStatus(agent, "approval", "running")).toBe("approval");
  expect(progressStatus(agent, undefined, "failed")).toBe("failed");
  expect(progressStatus({ status: "idle", parked: true }, undefined, undefined)).toBe("waiting");
  expect(progressStatus({ status: "completed" }, undefined, "running")).toBe("completed");
});

it("keeps an active command alongside recent actions without inventing plan totals", async () => {
  const runId = RunId.make("work-run");
  const at = (second: number) =>
    DateTime.makeUnsafe(`2026-09-04T12:00:${String(second).padStart(2, "0")}.000Z`);
  const base = (id: string, second: number) => ({
    id: TurnItemId.make(id),
    threadId: ThreadId.make("work-thread"),
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: second,
    status: "completed" as const,
    title: null,
    startedAt: at(second),
    completedAt: at(second),
    updatedAt: at(second),
  });
  const visible = (item: OrchestrationV2TurnItem): OrchestrationV2ProjectedTurnItem => ({
    position: item.ordinal,
    visibility: "local",
    sourceThreadId: item.threadId,
    sourceItemId: item.id,
    item,
  });

  const items = [
    visible({
      ...base("live", 0),
      type: "command_execution",
      input: "git status",
      status: "running",
      completedAt: null,
    }),
    ...Array.from({ length: 6 }, (_, i) =>
      visible({
        ...base(String(i), i + 1),
        type: "command_execution",
        input: "node test.js",
        output: "hidden",
      }),
    ),
    visible({
      ...base("update", 7),
      type: "assistant_message",
      phase: "commentary",
      streaming: false,
      messageId: MessageId.make("message"),
      text: "Checking the build.",
    }),
    visible({
      ...base("other", 8),
      runId: RunId.make("other"),
      type: "command_execution",
      input: "other",
    }),
  ];
  const work = workUpdates(items, runId);
  expect(work.steps.map((step) => step.id)).toEqual(["live", "5", "4", "3", "2"]);
  await using screen = await render(
    <ProgressCard
      label="Codex"
      title="Benchmark"
      status="running"
      verbose
      error={false}
      onOpen={undefined}
      {...work}
    />,
  );
  expect(screen.container.textContent).toContain("Work updates");
  expect(screen.container.textContent).toContain("Checking the build.");
  expect(screen.container.textContent).toContain("git");
  expect(screen.container.textContent).not.toContain("hidden");
  expect(screen.container.textContent).not.toContain("4/5");
});
