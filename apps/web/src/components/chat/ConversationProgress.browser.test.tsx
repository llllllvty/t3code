import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { makeStreamingTimelineFixture } from "../../test-fixtures";
import { ProgressCard, recentActivity, progressStatus } from "./ConversationProgress";

it("shows only current local steps and provider summaries, newest first", () => {
  const { visibleTurnItems, base, runId } = makeStreamingTimelineFixture();
  const thought = {
    ...visibleTurnItems[0]!,
    item: {
      ...base("summary", runId, 9),
      type: "reasoning" as const,
      text: "Checking the build",
      streaming: true,
    },
  };
  const command = {
    ...thought,
    item: {
      ...base("cmd", runId, 10),
      type: "command_execution" as const,
      input: "pnpm test",
      exitCode: 1,
    },
  };
  const activity = recentActivity(
    [...visibleTurnItems, thought, command, { ...thought, visibility: "inherited" }],
    runId,
  );
  expect(activity.map(({ status, text }) => [status, text])).toEqual([
    ["failed", "pnpm"],
    ["completed", "Checking the build"],
    ["completed", "read_file"],
  ]);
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
          detail="Implementation"
          progress=""
          steps={[
            { id: "a", text: "Plan", status: "completed" },
            { id: "b", text: "Implement", status: "running" },
          ]}
          activity={[
            {
              id: "s",
              reasoning: true,
              status: "running",
              text: "Reviewing tests " + "x".repeat(100),
            },
          ]}
        />
      </div>,
    );
    const panel = document.querySelector<HTMLElement>("[data-test-progress]")!;
    expect(panel.scrollWidth).toBe(panel.clientWidth);
    const content = () => document.body.textContent ?? "";
    expect(content()).toContain("Needs approval");
    expect(content()).toContain("1/2");
    expect(content().includes("Reviewing tests")).toBe(verbose);
    await act(async () =>
      document.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(),
    );
    expect(content().includes("Reviewing tests")).toBe(!verbose);
    expect(panel.scrollWidth).toBe(panel.clientWidth);
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Open Codex conversation"]')!
        .click(),
    );
    expect(onOpen).toHaveBeenCalledOnce();
  },
);

it("distinguishes child requests, live run changes and terminal outcomes", () => {
  const agent = { status: "running" as const };
  expect(progressStatus(agent, "user_input", "running")).toBe("user_input");
  expect(progressStatus(agent, "approval", "running")).toBe("approval");
  expect(progressStatus(agent, undefined, "failed")).toBe("failed");
  expect(progressStatus({ status: "idle", parked: true }, undefined, undefined)).toBe("waiting");
  expect(progressStatus({ status: "completed" }, undefined, "running")).toBe("completed");
});
