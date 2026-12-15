import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { useThreadRenameEditor } from "../ThreadRename";
import { SharedForkDisclosure } from "./SharedForkUpdates";
import { ForkList } from "./ForkNavigation";

const family = ["original", "child"].map((id, i) => ({
  environmentId: EnvironmentId.make("local"),
  id: ThreadId.make(id),
  title: id,
  updatedAt: "2026-12-15T09:30:00Z",
  createdAt: "2026-12-15T09:00:00Z",
  runtime: null,
  latestRun: null,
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
  const view = (id: string) => <SharedForkDisclosure key={id} peers={[<p key="reply">Reply</p>]} />;
  await using screen = await render(view("original"));
  const status = screen.getByText("Shared Fork · 1 linked chat");
  const hint = screen.getByText("New replies are included with your next message.");
  await expect.element(status).toBeVisible();
  const surface = status.element().closest("details")!;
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
