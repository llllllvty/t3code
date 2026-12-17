import { EnvironmentId, type MachineFileRequest, type MachineFileResult } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import * as Effect from "effect/Effect";
import { MachineFilesView } from "./MachineFilesDialog";

it("browses two machines, previews text and uploads to the selected remote directory", async () => {
  const local = EnvironmentId.make("here"),
    remote = EnvironmentId.make("there");
  let uploaded = false;
  const calls: { environmentId: EnvironmentId; input: MachineFileRequest }[] = [];
  const port = (id: EnvironmentId) => (input: MachineFileRequest) =>
    Effect.sync(() => {
      calls.push({ environmentId: id, input });
      const path = id === local ? "/work" : "/repo";
      const value = (): MachineFileResult => {
        switch (input.op) {
          case "inspect":
            return {
              type: "listing",
              entry: { kind: "directory", path, name: path, size: 0 },
              parent: "/",
              entries:
                id === local || uploaded
                  ? [{ name: "readme.txt", path: path + "/readme.txt", kind: "file", size: 5 }]
                  : [],
            };
          case "hash":
            return { type: "digest", sha256: "check" };
          case "read":
            return { type: "block", data: "aGVsbG8=", bytes: 5 };
          case "begin":
            return { type: "started", ticket: "transfer", path };
          case "commit":
            uploaded = true;
            return { type: "done", path };
          default:
            return { type: "done", path };
        }
      };
      return value();
    });
  await using _screen = await render(
    <MachineFilesView
      port={port}
      local={local}
      remote={remote}
      machines={[
        { id: local, label: "Local" },
        { id: remote, label: "Test SSH" },
      ]}
      onClose={() => {}}
    />,
  );
  const file = page.getByRole("button", { name: "readme.txt" });
  await expect.element(file).toBeVisible();
  await file.dblClick();
  await expect.element(page.getByText("hello")).toBeVisible();
  await page.getByRole("button", { name: "Copy", exact: true }).first().click();
  await expect.element(page.getByText(/SHA-256 verified/)).toBeVisible();
  expect(calls).toContainEqual({
    environmentId: remote,
    input: { op: "begin", name: "readme.txt", directory: "/repo" },
  });
  expect(calls).toContainEqual({
    environmentId: remote,
    input: { op: "append", ticket: "transfer", offset: 0, data: "aGVsbG8=" },
  });
  expect(page.getByRole("button", { name: "readme.txt" }).elements()).toHaveLength(2);
});

it("switches drives on the selected machine and disables inaccessible entries", async () => {
  const local = EnvironmentId.make("local"),
    remote = EnvironmentId.make("remote");
  const port = (id: EnvironmentId) => (input: MachineFileRequest) =>
    Effect.sync((): MachineFileResult => {
      if (input.op !== "inspect") throw Error("Unexpected operation");
      const home = input.path === "~";
      const path = home ? "C:\\Users\\tester" : input.path;
      return {
        type: "listing",
        entry: { kind: "directory", path, name: path, size: 0 },
        parent: home ? "C:\\Users" : path,
        ...(home && { drives: ["C:\\", id === remote ? "F:\\" : "D:\\"] }),
        entries: home
          ? []
          : [{ kind: "unavailable", name: "protected.sys", size: 0, path: path + "protected.sys" }],
      };
    });
  await using _screen = await render(
    <MachineFilesView
      local={local}
      remote={remote}
      port={port}
      machines={[
        { id: local, label: "Local" },
        { id: remote, label: "SSH" },
      ]}
      onClose={() => {}}
    />,
  );
  const right = page.getByRole("combobox", { name: "Right drive" });
  await right.selectOptions("F:\\");
  await expect.element(page.getByRole("button", { name: "protected.sys" })).toBeDisabled();
  await expect.element(page.getByText("Unavailable")).toBeVisible();
  await expect
    .element(page.getByRole("textbox", { name: "Directory path" }).last())
    .toHaveValue("F:\\");
  await expect.element(page.getByRole("combobox", { name: "Left drive" })).toHaveValue("C:\\");
  await expect.element(right).toHaveValue("F:\\");
});
