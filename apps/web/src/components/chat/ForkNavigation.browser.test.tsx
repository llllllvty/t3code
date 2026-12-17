import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { useThreadRenameEditor } from "../ThreadRename";
import { ForkSyncBadge, SharedForkDisclosure, SummaryFailure } from "./SharedForkUpdates";
import { ForkList } from "./ForkNavigation";

const family = ["original", "child"].map((id, i) => ({
  environmentId: EnvironmentId.make("local"),
  id: ThreadId.make(id),
  title: id,
  updatedAt: "2026-12-15T09:30:00Z",
  createdAt: "2026-12-15T09:00:00Z",
  runtime: null,
  latestRun: {
    runId: RunId.make(id),
    requestedAt: "2026-12-15T09:00:00Z",
    assistantMessageId: null,
    status: i ? ("running" as const) : ("completed" as const),
    startedAt: "2026-12-15T09:01:00Z",
    completedAt: i ? null : "2026-12-15T09:30:00Z",
  },
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  lineage: {
    parentThreadId: i ? ThreadId.make("original") : null,
    rootThreadId: ThreadId.make("original"),
    relationshipToParent: i ? ("fork" as const) : null,
    sharedFork: {
      groupId: ThreadId.make("group"),
      afterOrdinal: 0,
      ...(i ? { parentThroughOrdinal: 1 } : {}),
    },
  },
}));

it("keeps rows still on selection and renames the intended fork without navigating", async () => {
  const open = vi.fn();
  const update = vi.fn();
  function View({ id }: { id: string }) {
    const rename = useThreadRenameEditor(update, () => true);
    return (
      <ForkList
        current={family.find((t) => t.id === id)!}
        family={family}
        canRename
        rename={rename}
        compact={false}
        onOpen={open}
      />
    );
  }
  const view = (id: string) => <View id={id} />;
  await using screen = await render(view("original"));
  const completed = screen.getByText("completed").element();
  const running = screen.getByText("running").element();
  expect(completed.classList.contains("text-success-foreground")).toBe(true);
  expect(completed.previousElementSibling?.classList.contains("bg-success")).toBe(true);
  expect(running.classList.contains("text-warning-foreground")).toBe(true);
  expect(running.previousElementSibling?.classList.contains("bg-warning")).toBe(true);
  const position = () =>
    Array.from(document.querySelectorAll("nav time"), (el) => el.getBoundingClientRect().top);
  const before = position();
  expect(before).toHaveLength(2);
  await screen.rerender(view("child"));
  expect(position()).toEqual(before);
  expect(document.querySelector("[aria-current=page]")?.getAttribute("aria-label")).toBe("child");
  await screen.getByRole("button", { name: "Rename child" }).click();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("New name");
  await userEvent.keyboard("{Enter}");
  expect(update).toHaveBeenCalledExactlyOnceWith({
    environmentId: "local",
    input: { threadId: "child", title: "New name" },
  });
  expect(open).not.toHaveBeenCalled();
});

it("shows just the shared status until clicked and collapses on a thread switch", async () => {
  const view = (id: string) => (
    <SharedForkDisclosure
      key={id}
      sync={<ForkSyncBadge data={[]} error={null} />}
      peers={[<p key="reply">Reply</p>]}
    />
  );
  await using screen = await render(view("original"));
  const status = screen.getByText("Shared Fork · 1 linked chat");
  const hint = screen.getByText(
    "Replies sync locally when this chat is idle. Your next regular message includes them without starting an extra turn.",
  );
  await expect.element(status).toBeVisible();
  await expect.element(screen.getByText("Synced")).toBeVisible();
  const surface = status.element().closest("details")!;
  const fade = getComputedStyle(surface, "::before");
  expect(fade.backgroundImage).toContain("linear-gradient");
  expect(parseFloat(fade.height)).toBeGreaterThan(16);
  const centers = Array.from(surface.querySelector("summary")!.children, (element) => {
    const rect = element.getBoundingClientRect();
    return rect.y + rect.height / 2;
  });
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  expect(getComputedStyle(surface).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  await expect.element(hint).not.toBeVisible();
  await status.click();
  await expect.element(hint).toBeVisible();
  await status.click();
  await expect.element(hint).not.toBeVisible();
  await status.click();
  await screen.rerender(view("child"));
  await expect.element(hint).not.toBeVisible();
});

it("distinguishes incoming sync from task completion and loading", async () => {
  const first = ThreadId.make("first");
  const second = ThreadId.make("second");
  const data = [
    { threadId: first, pending: 1, failed: false },
    { threadId: second, pending: 1, failed: true },
  ];
  const badge = (peerId: ThreadId) => <ForkSyncBadge data={data} error={null} peerId={peerId} />;
  await using screen = await render(badge(first));
  expect(screen.container.textContent).toBe("Ready");
  await screen.rerender(
    <ForkSyncBadge
      data={[{ threadId: first, pending: 1, failed: false, summarizing: true }]}
      error={null}
    />,
  );
  expect(screen.container.textContent).toBe("Summarizing");
  await screen.rerender(badge(second));
  expect(screen.container.textContent).toBe("Failed");
  await screen.rerender(badge(ThreadId.make("third")));
  expect(screen.container.textContent).toBe("Synced");
  await screen.rerender(<ForkSyncBadge data={null} error={null} />);
  expect(screen.container.textContent).toBe("Checking…");
  await screen.rerender(<ForkSyncBadge data={[]} error="unavailable" />);
  expect(screen.container.textContent).toBe("Failed");
});

it("shows partial sync and enables manual retry only after automatic retries finish", async () => {
  const failure = {
    index: 2,
    runId: RunId.make("failed"),
    retries: 3,
    reason: "Empty summary",
    retrying: false,
  };
  const retry = vi.fn(async () => {});
  const view = (retrying: boolean) => (
    <>
      <ForkSyncBadge
        data={[
          {
            threadId: ThreadId.make("peer"),
            pending: 1,
            total: 38,
            failed: !retrying,
            failures: [{ ...failure, retrying }],
          },
        ]}
        error={null}
      />
      <SummaryFailure failure={{ ...failure, retrying }} onRetry={retry} />
    </>
  );
  const screen = await render(view(true));
  expect(screen.container.textContent).toContain("37/38 Synced · 1 Retrying");
  expect(screen.container.querySelector("button")).toBeNull();
  await screen.rerender(view(false));
  expect(screen.container.textContent).toContain("37/38 Synced · 1 Failed");
  expect(screen.container.textContent).toContain("Empty summary");
  await userEvent.click(screen.container.querySelector("button")!);
  expect(retry).toHaveBeenCalledTimes(1);
});
