import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../test/render";
import { SkillCenterView } from "./SkillCenter";

const env = EnvironmentId.make("local");
const project = ProjectId.make("p");
const skill = {
  name: "Review",
  description: "Check changes",
  projectId: null,
  enabled: true,
  instructions: "Inspect the diff",
};
const request = vi
  .fn()
  .mockResolvedValue({ _tag: "Success", value: { skills: [], draft: "Generated text" } });
const open = (insert: () => boolean, initial: "library" | "learn" = "library") =>
  render(
    <SkillCenterView
      query={{
        data: {
          skills: [
            skill,
            { ...skill, name: "Hidden", projectId: ProjectId.make("other") },
            { ...skill, name: "Disabled", enabled: false },
          ],
        },
        refresh: vi.fn(),
        isPending: false,
        error: null,
      }}
      targets={[{ label: "Lab", environmentId: EnvironmentId.make("remote") }]}
      request={request}
      projects={[]}
      projection={undefined}
      machineLabel="Local"
      models={[
        {
          label: "Example",
          selection: { instanceId: ProviderInstanceId.make("codex"), model: "example" },
        },
      ]}
      environmentId={env}
      projectId={project}
      threadId={null}
      initial={initial}
      close={vi.fn()}
      insert={insert}
    />,
  );
const button = (name: string) => page.getByRole("button", { name, exact: true });

it("only inserts enabled skills in this project on explicit selection", async () => {
  const insert = vi.fn(() => true);
  await using _screen = await open(insert);
  await expect.element(page.getByText("Review", { exact: true })).toBeVisible();
  expect(page.getByText("Hidden", { exact: true }).query()).toBeNull();
  await expect.element(button("Insert").nth(1)).toBeDisabled();
  await button("Insert").first().click();
  expect(insert).toHaveBeenCalledWith("Inspect the diff");
});
it("previews a selected model's draft without saving or sending a chat", async () => {
  request.mockClear();
  await using _screen = await open(() => true, "learn");
  await page.getByRole("textbox", { name: /Source/ }).fill("Notes");
  await expect.element(button("Generate draft")).toBeDisabled();
  await page
    .getByRole("combobox", { name: "Model" })
    .selectOptions(page.getByRole("option", { name: "Example" }));
  await button("Generate draft").click();
  await expect
    .element(page.getByRole("textbox", { name: /Instructions/ }))
    .toHaveValue("Generated text");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0].input).toMatchObject({
    action: "learn",
    source: "Notes",
    modelSelection: { model: "example" },
  });
});
it("copies only on confirmation to the chosen SSH environment", async () => {
  request.mockClear();
  await using _screen = await open(() => true);
  await button("Copy to SSH").first().click();
  await expect.element(button("Copy skill")).toBeDisabled();
  await page
    .getByRole("combobox", { name: "SSH machine" })
    .selectOptions(page.getByRole("option", { name: "Lab" }));
  expect(request).not.toHaveBeenCalled();
  await button("Copy skill").click();
  expect(request).toHaveBeenCalledWith({
    environmentId: "remote",
    input: { action: "save", previous: null, skill },
  });
});

it("saves only after the user names a skill and confirms the scope", async () => {
  request.mockClear();
  await using _screen = await open(() => true);
  await button("New skill").click();
  await expect.element(button("Save skill")).toBeDisabled();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Build");
  await page.getByRole("textbox", { name: /Instructions/ }).fill("Check the build");
  await page
    .getByRole("combobox", { name: /Scope/ })
    .selectOptions(page.getByRole("option", { name: /Global/ }));
  expect(request).not.toHaveBeenCalled();
  await button("Save skill").click();
  expect(request).toHaveBeenCalledWith({
    environmentId: env,
    input: {
      action: "save",
      previous: null,
      skill: {
        name: "Build",
        description: "",
        instructions: "Check the build",
        enabled: true,
        projectId: null,
      },
    },
  });
  await button("Delete").first().click();
  expect(request).toHaveBeenCalledTimes(1);
  await button("Delete skill").click();
  expect(request).toHaveBeenLastCalledWith({
    environmentId: env,
    input: { action: "remove", previous: skill },
  });
});
