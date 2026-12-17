import { useAtomValue } from "@effect/atom-react";
import { T, useGT, msg, useMessages, plural, part } from "gt-react";
import { createPortal } from "react-dom";
import { ArchiveIcon, Undo2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import {
  threadUndoLabel,
  threadUndoNoticeSummary,
  undoLatestThreadAction,
  useThreadUndoNotice,
} from "../../hooks/showThreadUndoNotice";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { InlineButton } from "../ui/button";
import { SidebarMenuItem } from "../ui/sidebar";

const SHORT_SUMMARY = {
  Settled: ({ count }: { count: number }) =>
    msg`${plural(
      { count },
      {
        "=1": "Settled,",
        other: part`Settled ${{ count }},`,
      },
    )}`,
  Snoozed: ({ count }: { count: number }) =>
    msg`${plural(
      { count },
      {
        "=1": "Snoozed,",
        other: part`Snoozed ${{ count }},`,
      },
    )}`,
  Unpinned: ({ count }: { count: number }) =>
    msg`${plural(
      { count },
      {
        "=1": "Unpinned,",
        other: part`Unpinned ${{ count }},`,
      },
    )}`,
  Discarded: ({ count }: { count: number }) =>
    msg`${plural(
      { count },
      {
        "=1": "Discarded,",
        other: part`Discarded ${{ count }},`,
      },
    )}`,
};

/** Archive floats over the workspace. Other undo actions stay in the sidebar footer. */
export function SidebarThreadUndoNotice() {
  const notice = useThreadUndoNotice((state) => state.notice);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const m = useMessages();
  // Short enough to fit beside the utility icons; screen readers hear the full summary.
  const gt = useGT();
  const [dismissed, setDismissed] = useState<typeof notice>(null);
  if (dismissed && dismissed !== notice) setDismissed(null);
  const summary =
    notice && notice.action !== "Archived"
      ? m(SHORT_SUMMARY[notice.action]({ count: notice.count }))
      : null;

  // Keeps the last text on screen while it fades out, then unmounts on transitionend.
  const [shownSummary, setShownSummary] = useState(summary);
  if (summary && summary !== shownSummary) setShownSummary(summary);
  const text = summary ?? shownSummary;
  if (notice?.action === "Archived") {
    if (dismissed === notice) return null;
    return createPortal(
      <div className="fixed bottom-4 right-4 z-50 flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-xl border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg">
        <ArchiveIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="font-medium">{threadUndoNoticeSummary(notice, m)}</span>
        <button
          type="button"
          onClick={undoLatestThreadAction}
          className="cursor-pointer rounded-md bg-muted px-2.5 py-1 font-medium hover:bg-accent"
        >
          <T>Undo</T>
        </button>
        <button
          type="button"
          aria-label={gt`Dismiss`}
          onClick={() => setDismissed(notice)}
          className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>,
      document.body,
    );
  }
  if (!text) return null;

  return (
    <SidebarMenuItem
      className="@container flex min-w-0 flex-1"
      aria-hidden={!summary}
      inert={!summary}
    >
      <div
        onTransitionEnd={(event) => {
          if (!summary && event.target === event.currentTarget) setShownSummary(null);
        }}
        // Reversed wrap: a summary that does not fit beside the undo button drops to a
        // second line that overflow hides, instead of truncating mid-word. Browse mode
        // reads the button first; the live announcement carries the full sentence.
        className={cn(
          "flex h-6 min-w-0 flex-1 flex-row-reverse flex-wrap gap-x-1 overflow-hidden text-2xs leading-6 whitespace-nowrap text-sidebar-muted-foreground transition-opacity duration-200 ease-out starting:opacity-0",
          !summary && "opacity-0",
        )}
      >
        <InlineButton className="min-w-0 shrink" onClick={undoLatestThreadAction}>
          {/* The icon's negative margin cancels its width, so beside the label it sits in
              clipped space; once the label is too wide it wraps away and the icon shows. */}
          <span className="flex h-6 min-w-0 flex-wrap justify-end overflow-hidden">
            <Undo2Icon className="-ml-4 h-6 w-4 @max-[1rem]:invisible" />
            <span>{threadUndoLabel(keybindings, m)}</span>
          </span>
        </InlineButton>
        <span>{text}</span>
      </div>
    </SidebarMenuItem>
  );
}
