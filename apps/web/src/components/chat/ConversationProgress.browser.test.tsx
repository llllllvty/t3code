import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { ProgressCard, progressStatus } from "./ConversationProgress";

it("shows a task without adding an empty disclosure or a duplicate title", async () => {
  await using _screen = await render(
    <ProgressCard
      label="Codex"
      title="Review patch"
      status="running"
      verbose
      steps={[]}
      error={false}
      onOpen={undefined}
    />,
  );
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
          title="Implementation"
          steps={[
            { id: "a", text: "Plan " + "x".repeat(100), status: "completed" },
            { id: "b", text: "Implement", status: "running" },
          ]}
        />
      </div>,
    );
    const panel = document.querySelector<HTMLElement>("[data-test-progress]")!;
    expect(panel.scrollWidth).toBe(panel.clientWidth);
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

it("distinguishes child requests, live run changes and terminal outcomes", () => {
  const agent = { status: "running" as const };
  expect(progressStatus(agent, "user_input", "running")).toBe("user_input");
  expect(progressStatus(agent, "approval", "running")).toBe("approval");
  expect(progressStatus(agent, undefined, "failed")).toBe("failed");
  expect(progressStatus({ status: "idle", parked: true }, undefined, undefined)).toBe("waiting");
  expect(progressStatus({ status: "completed" }, undefined, "running")).toBe("completed");
});
