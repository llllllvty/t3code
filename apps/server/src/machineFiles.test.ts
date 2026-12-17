import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { MACHINE_BLOCK_BYTES, MachineFileError } from "@t3tools/contracts";
import { copyMachinePath, previewFile, inspectPath } from "@t3tools/shared/machineFiles";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import { makeMachineFile } from "./machineFiles.ts";

const services = Layer.merge(NodeServices.layer, NodeCrypto.layer);
const fixture = Effect.gen(function* () {
  const port = yield* makeMachineFile;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const src = yield* fs.makeTempDirectoryScoped();
  const dst = yield* fs.makeTempDirectoryScoped();
  return { port, fs, path, src, dst };
});
it.effect(
  "copies multi-block binary files, empty folders and UTF-8 with verified no-clobber output",
  () =>
    Effect.gen(function* () {
      const { port, fs, path, src, dst } = yield* fixture;
      const file = path.join(src, "bytes.bin");
      const bytes = Uint8Array.from({ length: MACHINE_BLOCK_BYTES + 57 }, (_, i) => i % 256);
      yield* fs.writeFile(file, bytes);
      yield* fs.writeFileString(path.join(src, "note.txt"), "文件");
      yield* fs.makeDirectory(path.join(src, "empty"));
      const seen: number[] = [];
      const result = yield* copyMachinePath(port, port, src, dst, (p) => seen.push(p.bytes));
      expect(result.files).toBe(2);
      expect(seen.at(-1)).toBe(bytes.length + 6);
      const target = path.join(dst, path.basename(src));
      expect(Buffer.from(yield* fs.readFile(path.join(target, "bytes.bin"))).equals(bytes)).toBe(
        true,
      );
      expect(yield* previewFile(port, path.join(target, "note.txt"))).toBe("文件");
      expect((yield* inspectPath(port, path.join(target, "empty"))).entries).toEqual([]);
      expect((yield* Effect.flip(copyMachinePath(port, port, file, target))).message).toContain(
        "already exists",
      );
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect(
  "rejects traversal, corrupted data, out-of-order chunks and cleans up interrupted transfers",
  () =>
    Effect.gen(function* () {
      const { port, fs, path, src, dst } = yield* fixture;
      const file = path.join(src, "input.txt");
      yield* fs.writeFileString(file, "data");
      for (const name of ["../file", "..", "C:bad", "folder\\file", "CON"]) {
        expect((yield* Effect.flip(port({ op: "begin", directory: dst, name }))).message).toContain(
          "Unsafe",
        );
      }
      for (const reason of ["cancelled", "bad digest", "offset"]) {
        const failure = yield* Effect.flip(
          copyMachinePath(
            (req) =>
              req.op === "hash" && reason === "bad digest"
                ? Effect.succeed({ type: "digest" as const, sha256: "bad" })
                : port(req),
            (req) =>
              req.op === "append"
                ? reason === "cancelled"
                  ? Effect.fail(new MachineFileError({ message: reason }))
                  : port({ ...req, offset: reason === "offset" ? 12 : 0 })
                : port(req),
            file,
            dst,
          ),
        );
        expect(failure.message).toContain(reason === "bad digest" ? "SHA-256" : reason);
        expect(yield* fs.readDirectory(dst), reason).toEqual([]);
      }
    }).pipe(Effect.scoped, Effect.provide(services)),
);

it.effect("keeps readable siblings visible but refuses to copy incomplete directories", () =>
  Effect.gen(function* () {
    const { fs, path, src, dst, port } = yield* fixture;
    const hidden = path.join(src, "protected.sys");
    yield* fs.writeFileString(hidden, "protected");
    yield* fs.writeFileString(path.join(src, "note.txt"), "visible");
    const restricted = yield* makeMachineFile.pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        lstat: (p) => fs.lstat(p === hidden ? p + ".missing" : p),
      }),
    );
    const listing = yield* inspectPath(restricted, src);
    expect(listing.entries).toContainEqual({
      name: "protected.sys",
      path: hidden,
      size: 0,
      kind: "unavailable",
    });
    expect(listing.entries.find((e) => e.name === "note.txt")?.kind).toBe("file");
    expect((yield* Effect.flip(copyMachinePath(restricted, port, src, dst))).message).toContain(
      hidden,
    );
    expect(yield* fs.readDirectory(dst)).toEqual([]);
    expect((yield* Effect.flip(inspectPath(restricted, hidden))).message).toContain(".missing");
  }).pipe(Effect.scoped, Effect.provide(services)),
);
