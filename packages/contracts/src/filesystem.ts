import * as Schema from "effect/Schema";
import { NonBlankString, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const FILESYSTEM_BROWSE_PATH_MAX_LENGTH = 4096;
export const FILESYSTEM_METADATA_PATH_MAX_LENGTH = 4096;

export const FILESYSTEM_METADATA_BATCH_LIMIT = 64;

export const FilesystemGetMetadataInput = Schema.Struct({
  // Absolute host paths, including ~/; clients must anchor relative paths.
  paths: Schema.Array(
    NonBlankString.check(Schema.isMaxLength(FILESYSTEM_METADATA_PATH_MAX_LENGTH)),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(FILESYSTEM_METADATA_BATCH_LIMIT)),
});
export type FilesystemGetMetadataInput = typeof FilesystemGetMetadataInput.Type;

export const FilesystemEntryMetadata = Schema.Struct({
  kind: Schema.Literals(["file", "directory", "other"]),
  byteLength: Schema.optionalKey(NonNegativeInt),
  mimeType: Schema.optionalKey(TrimmedNonEmptyString),
});
export type FilesystemEntryMetadata = typeof FilesystemEntryMetadata.Type;

// Entries follow request order; null means missing, unreadable, or unsupported.
export const FilesystemGetMetadataResult = Schema.Struct({
  entries: Schema.Array(Schema.NullOr(FilesystemEntryMetadata)),
});
export type FilesystemGetMetadataResult = typeof FilesystemGetMetadataResult.Type;

export const FilesystemBrowseInput = Schema.Struct({
  partialPath: TrimmedNonEmptyString.check(Schema.isMaxLength(FILESYSTEM_BROWSE_PATH_MAX_LENGTH)),
  cwd: Schema.optional(NonBlankString.check(Schema.isMaxLength(FILESYSTEM_BROWSE_PATH_MAX_LENGTH))),
});
export type FilesystemBrowseInput = typeof FilesystemBrowseInput.Type;

export const FilesystemBrowseEntry = Schema.Struct({
  name: Schema.NonEmptyString,
  fullPath: Schema.NonEmptyString,
});
export type FilesystemBrowseEntry = typeof FilesystemBrowseEntry.Type;

export const FilesystemBrowseResult = Schema.Struct({
  parentPath: NonBlankString,
  entries: Schema.Array(FilesystemBrowseEntry),
});
export type FilesystemBrowseResult = typeof FilesystemBrowseResult.Type;

export const FilesystemBrowseFailure = Schema.Literals([
  "windows_path_unsupported",
  "current_project_required",
  "read_directory_failed",
]);
export type FilesystemBrowseFailure = typeof FilesystemBrowseFailure.Type;

function decodedFilesystemBrowseErrorMessage(props: object): string | undefined {
  if (!("message" in props)) return undefined;
  return typeof props.message === "string" ? props.message : undefined;
}

export class FilesystemBrowseError extends Schema.TaggedError<FilesystemBrowseError>()(
  "FilesystemBrowseError",
  {
    partialPath: Schema.optional(TrimmedNonEmptyString),
    cwd: Schema.optional(NonBlankString),
    failure: Schema.optional(FilesystemBrowseFailure),
    parentPath: Schema.optional(NonBlankString),
    platform: Schema.optional(TrimmedNonEmptyString),
    /** Set when the directory does not exist; older clients ignore it. */
    pathMissing: Schema.optional(Schema.Boolean),
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  // oxlint-disable-next-line effecttsgo/overridden-schema-constructor -- derives `message` from the other fields so callers do not pass it
  constructor(props: {
    readonly partialPath: string;
    readonly cwd?: string | undefined;
    readonly failure: FilesystemBrowseFailure;
    readonly parentPath?: string;
    readonly platform?: string;
    readonly pathMissing?: boolean;
    readonly cause?: unknown;
  }) {
    const cwd = props.cwd === undefined ? "" : ` from '${props.cwd}'`;
    super({
      ...props,
      message:
        decodedFilesystemBrowseErrorMessage(props) ??
        `Failed to browse filesystem path '${props.partialPath}'${cwd}.`,
    } as any);
  }
}

export const MACHINE_BLOCK_BYTES = 192 * 1024;
const filePath = Schema.NonEmptyString.check(Schema.isMaxLength(4096));
const ticket = Schema.String.check(Schema.isUUID());
export const MachineFileRead = Schema.Union([
  Schema.Struct({ op: Schema.Literal("inspect"), path: filePath }),
  Schema.Struct({ op: Schema.Literal("read"), path: filePath, offset: NonNegativeInt }),
  Schema.Struct({ op: Schema.Literal("hash"), path: filePath }),
]);
export const MachineFileWrite = Schema.Union([
  Schema.Struct({ op: Schema.Literals(["mkdir", "begin"]), directory: filePath, name: filePath }),
  Schema.Struct({
    op: Schema.Literal("append"),
    ticket,
    offset: NonNegativeInt,
    data: Schema.String.check(Schema.isMaxLength((MACHINE_BLOCK_BYTES * 4) / 3)),
  }),
  Schema.Struct({
    op: Schema.Literal("commit"),
    ticket,
    size: NonNegativeInt,
    sha256: Schema.String,
  }),
  Schema.Struct({ op: Schema.Literal("abort"), ticket }),
]);
export const MachineFileRequest = Schema.Union([MachineFileRead, MachineFileWrite]);
export type MachineFileRequest = typeof MachineFileRequest.Type;
export const MachineEntry = Schema.Struct({
  name: Schema.String,
  path: filePath,
  kind: Schema.Literals(["file", "directory", "unsupported", "unavailable"]),
  size: NonNegativeInt,
});
export type MachineEntry = typeof MachineEntry.Type;
export const MachineFileResult = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("listing"),
    entry: MachineEntry,
    parent: filePath,
    entries: Schema.Array(MachineEntry),
    drives: Schema.optionalKey(Schema.Array(filePath)),
  }),
  Schema.Struct({ type: Schema.Literal("block"), data: Schema.String, bytes: NonNegativeInt }),
  Schema.Struct({ type: Schema.Literal("digest"), sha256: Schema.String }),
  Schema.Struct({ type: Schema.Literal("started"), ticket, path: filePath }),
  Schema.Struct({ type: Schema.Literal("done"), path: filePath }),
]);
export type MachineFileResult = typeof MachineFileResult.Type;
export class MachineFileError extends Schema.TaggedError<MachineFileError>()("MachineFileError", {
  message: Schema.String,
}) {}
