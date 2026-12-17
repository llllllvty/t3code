import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { ToastProvider, toastManager } from "./toast";

describe("toastManager", () => {
  it("shows a toast added before any provider mounted", async () => {
    toastManager.add({ type: "info", title: "Raised before the first render" });

    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);

    await expect.element(page.getByText("Raised before the first render")).toBeVisible();
  });

  it("makes the card clickable without stealing the corner dismiss action", async () => {
    const onClick = vi.fn();
    toastManager.add({
      type: "success",
      title: "Thread completed",
      description: "SvnLfs · Review",
      data: {
        hideCopyButton: true,
        cardAction: { label: "Open thread · SvnLfs · Review", onClick },
      },
    });
    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);
    const card = page.getByRole("button", { name: "Open thread · SvnLfs · Review" });
    await expect.element(card).toBeVisible();
    const bounds = card.element().getBoundingClientRect();
    for (const text of ["Thread completed", "SvnLfs · Review"]) {
      const box = page.getByText(text).element().getBoundingClientRect();
      expect(bounds.left).toBeLessThanOrEqual(box.left);
      expect(bounds.right).toBeGreaterThanOrEqual(box.right);
      expect(bounds.top).toBeLessThanOrEqual(box.top);
      expect(bounds.bottom).toBeGreaterThanOrEqual(box.bottom);
    }
    await card.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    await page.getByRole("button", { name: "Dismiss notification" }).click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("clamps a long error description unless the toast asks for all of it", async () => {
    const clamped = "Clamped: the peer said no. ".repeat(8);
    const whole = "Whole: the peer said no. ".repeat(8);
    toastManager.add({ type: "error", title: "Clamped error", description: clamped });
    toastManager.add({
      type: "error",
      title: "Whole error",
      description: whole,
      data: { fullDescription: true },
    });

    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);

    await expect.element(page.getByText(clamped.trim())).toHaveClass("line-clamp-4");
    await expect.element(page.getByText(whole.trim())).not.toHaveClass("line-clamp-4");
  });
});
