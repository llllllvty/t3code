import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ProjectId, T3SkillRequest } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { makeMcpTestBaseLayer } from "../testkit/McpToolkitSupport.ts";
import { ServerConfig } from "./config.ts";
import { makeSkillLibrary } from "./skillLibrary.ts";

const testLayer = makeMcpTestBaseLayer({ prefix: "t3-skills-" });
const skill = {
  name: "Review",
  description: "Review changes",
  instructions: "Check the diff",
  enabled: true,
  projectId: null,
};
const list = { action: "list" } as const;

it.effect(
  "persists independent project and global skills, rejects stale edits and duplicate copies",
  () =>
    Effect.gen(function* () {
      const request = yield* makeSkillLibrary;
      expect((yield* request(list)).skills).toEqual([]);
      yield* request({ action: "save", previous: null, skill });
      const project = { ...skill, projectId: ProjectId.make("local") };
      yield* request({ action: "save", previous: null, skill: project });
      const reopened = yield* makeSkillLibrary;
      expect((yield* reopened(list)).skills).toEqual([skill, project]);
      const duplicate = yield* Effect.flip(
        reopened({ action: "save", previous: null, skill: { ...skill, name: "review" } }),
      );
      expect(duplicate.message).toContain("already exists");
      const disabled = { ...skill, enabled: false };
      yield* reopened({ action: "save", previous: { ...skill }, skill: disabled });
      const stale = yield* Effect.flip(request({ action: "remove", previous: skill }));
      expect(stale.message).toContain("changed");
      yield* request({ action: "remove", previous: disabled });
      expect((yield* reopened(list)).skills).toEqual([project]);
    }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it.effect("does not replace a damaged library", () =>
  Effect.gen(function* () {
    const request = yield* makeSkillLibrary;
    const path = yield* Path.Path;
    const config = yield* ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const file = path.join(config.stateDir, "skills.json");
    yield* fs.writeFileString(file, "invalid");
    yield* Effect.flip(request({ action: "save", previous: null, skill }));
    expect(yield* fs.readFileString(file)).toBe("invalid");
  }).pipe(Effect.provide(testLayer), Effect.scoped),
);

it("rejects empty instructions and unbounded learning input", () => {
  const check = Schema.is(T3SkillRequest);
  expect(check({ action: "save", previous: null, skill: { ...skill, instructions: "" } })).toBe(
    false,
  );
  expect(
    check({
      action: "learn",
      source: "a".repeat(24001),
      modelSelection: { instanceId: "codex", model: "a" },
      projectId: null,
    }),
  ).toBe(false);
});
