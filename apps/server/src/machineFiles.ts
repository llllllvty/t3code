import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as NodeOS from "node:os";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { hashMachineFile, type MachinePort } from "@t3tools/shared/machineFiles";
import {
  MACHINE_BLOCK_BYTES,
  MachineFileError,
  type MachineEntry,
  type MachineFileRequest,
} from "@t3tools/contracts";

type Upload = { target: string; temp: string; offset: number; busy: boolean; last: number };
const uploads = new Map<string, Upload>();
const fail = (message: string) => new MachineFileError({ message });
export const makeMachineFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const random = yield* SecureRandom.SecureRandom;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* HostProcess.Environment;
  // Ask Windows for assigned letters without opening disconnected network drives.
  const windowsDrives = spawner
    .string(
      ChildProcess.make(
        windowsPowerShellPath(env),
        ["-NoProfile", "-NonInteractive", "-Command", "[Environment]::GetLogicalDrives()"],
        { stdin: "ignore", stderr: "ignore", windowsHide: true },
      ),
    )
    .pipe(
      Effect.timeout("5 seconds"),
      Effect.map((output) => output.split(/\r?\n/).filter((root) => /^[A-Z]:\\$/i.test(root))),
      Effect.catch((error) =>
        Effect.as(Effect.logWarning("Cannot list Windows drives", error), [] as string[]),
      ),
    );

  const absolute = (value: string) => {
    const p = value === "~" ? NodeOS.homedir() : value;
    return !path.isAbsolute(p) ||
      p.includes("\0") ||
      (platform === "win32" && (!/^[a-z]:[\\/]/i.test(p) || p.slice(2).includes(":")))
      ? Effect.fail(fail("Use an absolute local path or ~."))
      : Effect.succeed(path.normalize(p));
  };
  const entry = (p: string) =>
    fs.lstat(p).pipe(
      Effect.map((info): MachineEntry => ({
        name: path.basename(p) || p,
        path: p,
        size: info.type === "File" ? Number(info.size) : 0,
        kind:
          info.type === "Directory" ? "directory" : info.type === "File" ? "file" : "unsupported",
      })),
    );
  const discard = Effect.fn("MachineFiles.discard")(function* (id: string, upload: Upload) {
    uploads.delete(id);
    yield* fs.remove(upload.temp);
  });
  // One idle timer per upload, including abandoned requests after a lost tunnel.
  const expire = Effect.fn("MachineFiles.expire")(function* (id: string, upload: Upload) {
    while (uploads.has(id)) {
      yield* Effect.sleep("5 minutes");
      if (
        uploads.has(id) &&
        !upload.busy &&
        (yield* Clock.currentTimeMillis) - upload.last >= 300000
      ) {
        yield* discard(id, upload).pipe(
          Effect.catch(() => Effect.logWarning("Could not remove expired transfer")),
        );
      }
    }
  });
  const execute = Effect.fn("MachineFiles.execute")(function* (input: MachineFileRequest) {
    if ("path" in input) {
      const p = yield* absolute(input.path);
      const item = yield* entry(p);
      if (input.op === "inspect") {
        const names = item.kind === "directory" ? yield* fs.readDirectory(p) : [];
        if (names.length > 10000)
          return yield* fail("Directory exceeds 10,000 entries. Enter a more specific path.");
        const entries = yield* Effect.forEach(
          names,
          (name) => {
            const child = path.join(p, name);
            // Protected files and disappearing entries must not hide their siblings.
            return entry(child).pipe(
              Effect.orElseSucceed((): MachineEntry => ({
                name,
                path: child,
                kind: "unavailable",
                size: 0,
              })),
            );
          },
          { concurrency: 24 },
        );
        const drives =
          platform === "win32" && input.path === "~" ? yield* windowsDrives : undefined;
        return {
          type: "listing",
          entry: item,
          parent: path.dirname(p),
          entries,
          ...(drives && { drives }),
        } as const;
      }
      if (item.kind !== "file") return yield* fail("Only regular files can be read.");
      if (input.op === "hash")
        return { type: "digest", sha256: yield* hashMachineFile(fs.stream(p)) } as const;
      const chunks = yield* Stream.runCollect(
        fs.stream(p, { offset: input.offset, bytesToRead: MACHINE_BLOCK_BYTES }),
      );
      const block = Buffer.concat(chunks);
      return { type: "block", data: block.toString("base64"), bytes: block.length } as const;
    }
    if ("directory" in input) {
      const { name } = input;
      if (/[\\/:<>|?*"\x00-\x1f]|[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))
        return yield* fail("Unsafe or non-portable file name.");
      const directory = yield* absolute(input.directory);
      if ((yield* entry(directory)).kind !== "directory")
        return yield* fail("Select a destination directory.");
      const target = path.join(directory, name);
      if (input.op === "mkdir") {
        yield* fs.makeDirectory(target);
        return { type: "done", path: target } as const;
      }
      if (uploads.size >= 64) return yield* fail("Too many open transfers.");
      if (yield* fs.exists(target))
        return yield* fail("Destination already exists. Choose another folder.");
      const ticket = yield* random.uuidV4();
      const temp = path.join(directory, ".t3-" + (yield* random.uuidV4()) + ".part");
      const upload = { target, temp, offset: 0, busy: false, last: yield* Clock.currentTimeMillis };
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          yield* fs.writeFile(temp, new Uint8Array(), { flag: "wx", mode: 0o600 });
          uploads.set(ticket, upload);
          yield* Effect.forkDetach(expire(ticket, upload));
        }),
      );
      return { type: "started", ticket, path: target } as const;
    }
    const upload = uploads.get(input.ticket);
    if (!upload || upload.busy) return yield* fail("Transfer expired or busy.");
    upload.busy = true;
    return yield* Effect.gen(function* () {
      if (input.op === "append") {
        if (upload.offset !== input.offset) return yield* fail("Unexpected file offset.");
        const bytes = Buffer.from(input.data, "base64");
        if (!bytes.length || bytes.toString("base64") !== input.data)
          return yield* fail("Invalid data block.");
        yield* fs.writeFile(upload.temp, bytes, { flag: "a" });
        upload.offset += bytes.length;
        upload.last = yield* Clock.currentTimeMillis;
      } else {
        if (input.op === "commit") {
          if (
            upload.offset !== input.size ||
            (yield* hashMachineFile(fs.stream(upload.temp))) !== input.sha256
          )
            return yield* fail("SHA-256 verification failed.");
          // Atomic create without overwriting a file that appeared during transfer.
          yield* fs.link(upload.temp, upload.target);
        }
        yield* discard(input.ticket, upload);
      }
      return { type: "done", path: upload.target } as const;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          upload.busy = false;
        }),
      ),
    );
  });
  const port: MachinePort = (input) =>
    execute(input).pipe(Effect.mapError((error) => fail(error.message)));
  return port;
}).pipe(Effect.provide(NodeChildProcessSpawner.layer));
export const machineFile = (request: MachineFileRequest) =>
  makeMachineFile.pipe(Effect.flatMap((port) => port(request)));
