import { T, useGT } from "gt-react";
import { MachineFileError, type EnvironmentId, type MachineEntry } from "@t3tools/contracts";
import {
  copyMachinePath,
  inspectPath,
  previewFile,
  type MachinePort,
} from "@t3tools/shared/machineFiles";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ArrowUp, ArrowRight, ArrowLeft, Folder, FileText, RefreshCw } from "lucide-react";
import { filesystemEnvironment } from "../../state/filesystem";
import { useAtomCommand } from "../../state/use-atom-command";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogPanel } from "../ui/dialog";
import { Button } from "../ui/button";

type Machine = { id: EnvironmentId; label: string };
type Pane = {
  id: EnvironmentId;
  path: string;
  parent: string;
  drives?: readonly string[] | undefined;
  entries: readonly MachineEntry[];
  selection?: MachineEntry;
};
const empty = (id: EnvironmentId): Pane => ({ id, path: "", parent: "", entries: [] });
const size = (n: number) =>
  n < 1024
    ? Math.round(n) + " B"
    : n < 1048576
      ? (n / 1024).toFixed(1) + " KB"
      : (n / 1048576).toFixed(1) + " MB";
const dragType = "application/x-t3-machine-entry";
type BrowserProps = {
  local: EnvironmentId;
  remote: EnvironmentId;
  machines: Machine[];
  onClose: () => void;
};
export function MachineFilesDialog(props: BrowserProps) {
  const read = useAtomCommand(filesystemEnvironment.machineRead, { reportFailure: false });
  const write = useAtomCommand(filesystemEnvironment.machineWrite, { reportFailure: false });
  const port =
    (environmentId: EnvironmentId): MachinePort =>
    (input) =>
      Effect.tryPromise({
        try: async () => {
          const result =
            input.op === "inspect" || input.op === "read" || input.op === "hash"
              ? await read({ environmentId, input })
              : await write({ environmentId, input });
          if (result._tag === "Failure") throw Cause.squash(result.cause);
          return result.value;
        },
        catch: (err) =>
          new MachineFileError({
            message:
              err instanceof Error
                ? err.message
                : "File operation failed. Check permissions and both T3 versions.",
          }),
      });
  return <MachineFilesView {...props} port={port} />;
}

export function MachineFilesView({
  local,
  remote,
  machines,
  onClose,
  port,
}: BrowserProps & { port: (environmentId: EnvironmentId) => MachinePort }) {
  const gt = useGT();
  const [panes, setPanes] = useState([empty(local), empty(remote)]);
  const [preview, setPreview] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [percent, setPercent] = useState(0);
  const active = useRef<AbortController | null>(null);
  const drag = useRef<{ id: EnvironmentId; path: string } | null>(null);
  const setPane = (i: number, pane: Pane) =>
    setPanes((prev) => prev.map((item, j) => (i === j ? pane : item)));
  const load = (i: number, id: EnvironmentId, path: string) =>
    inspectPath(port(id), path).pipe(
      Effect.flatMap((list) => {
        if (list.entry.kind !== "directory")
          return Effect.fail(new MachineFileError({ message: "Enter a directory path." }));
        setPane(i, {
          id,
          path: list.entry.path,
          parent: list.parent,
          drives: list.drives ?? (panes[i]?.id === id ? panes[i]?.drives : undefined),
          entries: list.entries.toSorted(
            (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name),
          ),
        });
        return Effect.void;
      }),
    );
  async function run(effect: Effect.Effect<unknown, MachineFileError>, message = gt`Loading…`) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    setNotice(message);
    setPercent(0);
    setPreview(null);
    const exit = await Effect.runPromiseExit(effect, { signal: controller.signal });
    if (active.current !== controller) return;
    active.current = null;
    setBusy(false);
    if (exit._tag === "Failure") {
      setNotice("");
      const cause = Cause.squash(exit.cause);
      setError(
        controller.signal.aborted
          ? gt`Cancelled. Verified files already copied are kept.`
          : cause instanceof Error
            ? cause.message
            : gt`File operation failed.`,
      );
    } else if (message === gt`Loading…`) setNotice("");
  }
  const init = useEffectEvent(
    () =>
      void run(Effect.forEach([local, remote], (id, i) => load(i, id, "~"), { concurrency: 2 })),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the two SSH filesystem roots on mount and cancel I/O on close
  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) init();
    });
    return () => {
      mounted = false;
      active.current?.abort();
      active.current = null;
    };
  }, []);
  function copy(id: EnvironmentId, paths: string[], i: number) {
    const dest = panes[i]!;
    if (!dest.path || dest.id === id || !paths.length) return;
    const start = performance.now();
    void run(
      Effect.gen(function* () {
        let verified = 0;
        for (const path of paths) {
          const result = yield* copyMachinePath(port(id), port(dest.id), path, dest.path, (p) => {
            const rate = (verified + p.bytes) / Math.max(0.01, (performance.now() - start) / 1000);
            const eta = rate ? Math.ceil((p.total - p.bytes) / rate) : null;
            setPercent(p.total ? (p.bytes / p.total) * 100 : 0);
            setNotice(
              [
                p.name,
                p.files + "/" + p.count + " files",
                size(p.bytes) + " / " + size(p.total),
                size(rate) + "/s",
                eta === null ? "Preparing" : eta ? eta + "s left" : "Verifying",
              ].join(" · "),
            );
          });
          verified += result.bytes;
        }
        setPercent(100);
        setNotice("SHA-256 verified · " + size(verified) + " copied");
        yield* load(i, dest.id, dest.path);
      }),
      gt`Preparing transfer…`,
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="w-[94vw] max-w-5xl sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <T>Browse Files</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              {panes.map((pane, i) => {
                const other = panes[1 - i]!;
                const open = (path: string) => void run(load(i, pane.id, path));
                return (
                  <section
                    key={pane.id}
                    className="min-w-0 rounded-lg border bg-background"
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "copy";
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (busy) return;
                      if (e.dataTransfer.types.includes(dragType) && drag.current) {
                        copy(drag.current.id, [drag.current.path], i);
                        return;
                      }
                      const paths = Array.from(e.dataTransfer.files, (file) =>
                        window.desktopBridge?.getPathForFile?.(file),
                      ).filter((path): path is string => !!path);
                      if (paths.length) copy(local, paths, i);
                    }}
                  >
                    <div className="flex items-center gap-2 border-b p-2">
                      <select
                        aria-label={i ? gt`Right machine` : gt`Left machine`}
                        className="min-w-0 flex-1 bg-background font-medium"
                        disabled={busy}
                        value={pane.id}
                        onChange={(e) => {
                          const machine = machines.find((m) => m.id === e.target.value);
                          if (machine) void run(load(i, machine.id, "~"));
                        }}
                      >
                        {machines.map((m) => (
                          <option key={m.id} value={m.id} disabled={m.id === other.id}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || !pane.selection || !other.path}
                        onClick={() =>
                          pane.selection && copy(pane.id, [pane.selection.path], 1 - i)
                        }
                      >
                        {i === 1 && <ArrowLeft />}
                        <T>Copy</T>
                        {i === 0 && <ArrowRight />}
                      </Button>
                    </div>
                    <form
                      key={pane.id + pane.path}
                      className="flex items-center gap-1 border-b px-2 py-1.5"
                      onSubmit={(e) => {
                        e.preventDefault();
                        open(String(new FormData(e.currentTarget).get("path")));
                      }}
                    >
                      <button
                        type="button"
                        aria-label={gt`Parent directory`}
                        disabled={!pane.parent || pane.parent === pane.path || busy}
                        onClick={() => open(pane.parent)}
                      >
                        <ArrowUp className="size-4" />
                      </button>
                      {!!pane.drives?.length && (
                        <select
                          aria-label={i ? gt`Right drive` : gt`Left drive`}
                          className="rounded border bg-background px-1 py-1 font-medium"
                          disabled={busy}
                          value={pane.path.slice(0, 3).toUpperCase()}
                          onChange={(e) => open(e.target.value)}
                        >
                          {pane.drives.map((drive) => (
                            <option key={drive} value={drive}>
                              {drive.slice(0, 2)}
                            </option>
                          ))}
                        </select>
                      )}
                      <input
                        aria-label={gt`Directory path`}
                        name="path"
                        placeholder={gt`Enter directory…`}
                        className="min-w-0 flex-1 rounded bg-muted px-2 py-1"
                        defaultValue={pane.path}
                        disabled={busy}
                      />
                      <button aria-label={gt`Load directory`} disabled={busy}>
                        <RefreshCw className="size-3.5" />
                      </button>
                    </form>
                    <div className="h-[39vh] overflow-auto p-1">
                      {pane.entries.map((entry) => (
                        <button
                          type="button"
                          key={entry.path}
                          aria-label={entry.name}
                          disabled={
                            busy || entry.kind === "unsupported" || entry.kind === "unavailable"
                          }
                          draggable={!busy && (entry.kind === "file" || entry.kind === "directory")}
                          onDragStart={(e) => {
                            drag.current = { id: pane.id, path: entry.path };
                            e.dataTransfer.setData(dragType, "copy");
                          }}
                          onDragEnd={() => {
                            drag.current = null;
                          }}
                          onClick={() => setPane(i, { ...pane, selection: entry })}
                          onDoubleClick={() =>
                            entry.kind === "directory"
                              ? open(entry.path)
                              : void run(
                                  previewFile(port(pane.id), entry.path).pipe(
                                    Effect.tap((text) =>
                                      Effect.sync(() => setPreview({ name: entry.name, text })),
                                    ),
                                  ),
                                )
                          }
                          className={
                            "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left " +
                            (entry.path === pane.selection?.path
                              ? "bg-accent text-accent-foreground"
                              : "hover:bg-muted")
                          }
                        >
                          {entry.kind === "directory" ? (
                            <Folder className="size-4 shrink-0 text-warning-foreground" />
                          ) : (
                            <FileText className="size-4 shrink-0" />
                          )}
                          <span className="truncate">{entry.name}</span>
                          <span className="ml-auto shrink-0 text-muted-foreground">
                            {entry.kind === "file"
                              ? size(entry.size)
                              : entry.kind === "unsupported"
                                ? gt`Link`
                                : entry.kind === "unavailable"
                                  ? gt`Unavailable`
                                  : ""}
                          </span>
                        </button>
                      ))}
                      {!busy && pane.path && !pane.entries.length && (
                        <p className="p-3 text-muted-foreground">
                          <T>Empty folder</T>
                        </p>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
            {preview && (
              <div>
                <strong>
                  {preview.name} · <T>UTF-8 preview (first 192 KB)</T>
                </strong>
                <pre className="mt-1 max-h-[18vh] overflow-auto rounded bg-muted p-2 select-text">
                  {preview.text}
                </pre>
              </div>
            )}
            {error && (
              <p role="alert" className="break-all text-destructive">
                {error}
              </p>
            )}
            <div className="flex items-center gap-3">
              <span role="status" className="min-w-0 flex-1 break-all text-muted-foreground">
                {notice ||
                  gt`Double-click to open or preview. Drag to the other pane to copy. Existing files are never replaced.`}
              </span>
              {busy && (
                <Button variant="outline" size="xs" onClick={() => active.current?.abort()}>
                  <T>Cancel</T>
                </Button>
              )}
            </div>
            {busy && <progress className="h-1 w-full" max={100} value={percent} />}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
