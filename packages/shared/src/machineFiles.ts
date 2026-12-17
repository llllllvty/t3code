import { sha256 } from "@noble/hashes/sha2";
import * as Stream from "effect/Stream";
import * as Hex from "effect/encoding/Hex";
import {
  MachineFileError,
  type MachineFileRequest,
  type MachineFileResult,
  type MachineEntry,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";

export type MachinePort = (
  request: MachineFileRequest,
) => Effect.Effect<MachineFileResult, MachineFileError>;
export type TransferProgress = {
  name: string;
  bytes: number;
  total: number;
  files: number;
  count: number;
};
const invalid = () =>
  new MachineFileError({ message: "Unexpected file response. Check both T3 versions." });
export const inspectPath = Effect.fn("MachineFiles.inspect")(function* (
  port: MachinePort,
  path: string,
) {
  const listing = yield* port({ op: "inspect", path });
  if (listing.type !== "listing") return yield* invalid();
  return listing;
});
export const previewFile = Effect.fn("MachineFiles.preview")(function* (
  port: MachinePort,
  path: string,
) {
  const block = yield* port({ op: "read", path, offset: 0 });
  if (block.type !== "block") return yield* invalid();
  const decoded = Base64.decodeString(block.data);
  if (Result.isFailure(decoded)) return yield* invalid();
  const text = decoded.success;
  if (text.includes("\0"))
    return yield* new MachineFileError({ message: "Binary file. Copy it to open locally." });
  return text;
});
export const copyMachinePath = Effect.fn("MachineFiles.copy")(function* (
  source: MachinePort,
  destination: MachinePort,
  path: string,
  directory: string,
  progress?: (state: TransferProgress) => void,
) {
  const root = yield* inspectPath(source, path);
  const plan: { entry: MachineEntry; parent: number }[] = [{ entry: root.entry, parent: -1 }];
  let total = 0,
    count = 0;
  for (let i = 0; i < plan.length; i++) {
    const { entry } = plan[i]!;
    if (entry.kind === "unavailable")
      return yield* new MachineFileError({ message: "Cannot access " + entry.path });
    if (entry.kind === "unsupported")
      return yield* new MachineFileError({
        message: "Links and special files cannot be copied: " + entry.name,
      });
    if (entry.kind === "directory") {
      const listing = i === 0 ? root : yield* inspectPath(source, entry.path);
      for (const child of listing.entries) plan.push({ entry: child, parent: i });
      if (plan.length > 50000)
        return yield* new MachineFileError({ message: "Transfer exceeds 50,000 entries." });
    } else {
      total += entry.size;
      count++;
    }
  }
  const folders = new Map<number, string>([[-1, directory]]);
  let bytes = 0,
    files = 0;
  let sha256: string | undefined;
  for (const [i, { entry, parent }] of plan.entries()) {
    const folder = folders.get(parent)!;
    const name = entry.name;
    const report = () => progress?.({ name, bytes, total, files, count });
    report();
    if (entry.kind === "directory") {
      const result = yield* destination({ op: "mkdir", name, directory: folder });
      if (result.type !== "done") return yield* invalid();
      folders.set(i, result.path);
      continue;
    }
    const hash = yield* source({ op: "hash", path: entry.path });
    if (hash.type !== "digest") return yield* invalid();
    let committed = false;
    yield* Effect.acquireUseRelease(
      destination({ op: "begin", directory: folder, name }),
      (upload) =>
        Effect.gen(function* () {
          if (upload.type !== "started") return yield* invalid();
          const ticket = upload.ticket;
          let offset = 0;
          while (offset < entry.size) {
            const block = yield* source({ op: "read", path: entry.path, offset });
            if (block.type !== "block" || !block.bytes || offset + block.bytes > entry.size)
              return yield* new MachineFileError({
                message: "Source file changed during transfer.",
              });
            const ack = yield* destination({ op: "append", ticket, data: block.data, offset });
            if (ack.type !== "done") return yield* invalid();
            offset += block.bytes;
            bytes += block.bytes;
            report();
          }
          const result = yield* destination({
            op: "commit",
            ticket,
            size: entry.size,
            sha256: hash.sha256,
          });
          if (result.type !== "done") return yield* invalid();
          committed = true;
        }),
      (upload) =>
        committed || upload.type !== "started"
          ? Effect.void
          : destination({ op: "abort", ticket: upload.ticket }).pipe(
              Effect.catch(() => Effect.logWarning("Transfer cleanup deferred to expiry")),
            ),
    );
    files++;
    if (i === 0) sha256 = hash.sha256;
    report();
  }
  return { files, bytes, ...(sha256 ? { sha256 } : {}) };
});

export const hashMachineFile = Effect.fn("MachineFiles.hash")(function* <E>(
  stream: Stream.Stream<Uint8Array, E>,
) {
  const hash = sha256.create();
  yield* Stream.runForEach(stream, (chunk) =>
    Effect.sync(() => {
      hash.update(chunk);
    }),
  );
  return Hex.encode(hash.digest());
});
