import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { ComposerUsageMeter } from "./ComposerUsageMeter";

it("shows both Antigravity families and reset times behind one meter", async () => {
  const instanceId = ProviderInstanceId.make("antigravity");
  const checkedAt = "2026-12-15T09:00:00.000Z";
  const resetsAt = "2099-12-20T09:00:00.000Z";
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", type: "oauth-personal", label: "Google" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Session",
          windowDurationMins: 300,
          usedPercent: 11,
          resetsAt,
        },
        { id: "gemini-weekly", kind: "weekly", label: "Weekly", usedPercent: 19, resetsAt },
        { id: "3p-weekly", kind: "weekly", label: "Claude and GPT weekly", usedPercent: 0 },
        {
          id: "3p-5h",
          kind: "session",
          label: "Claude and GPT session",
          windowDurationMins: 300,
          usedPercent: 0,
        },
      ],
    },
  };
  await using screen = await render(
    <ComposerUsageMeter
      environmentId={EnvironmentId.make("local")}
      providerInstanceId={instanceId}
      model={null}
      providers={[provider]}
      sources={[]}
      threadRef={null}
      runId={null}
      turns={[]}
      contextWindow={null}
      providerThreadId={null}
    />,
  );
  await screen.getByRole("button", { name: "Context window and usage limits" }).click();
  await expect.element(page.getByText("Gemini Models")).toBeVisible();
  await expect.element(page.getByText("Claude and GPT Models")).toBeVisible();
  await expect.element(page.getByText("81% left")).toBeVisible();
  await expect.element(page.getByText("89% left")).toBeVisible();
  expect(page.getByText("100% left").elements()).toHaveLength(2);
  expect(page.getByText("Weekly limit").elements()).toHaveLength(2);
  expect(page.getByText("5h limit").elements()).toHaveLength(2);
  expect(document.querySelectorAll("time[datetime='" + resetsAt + "']")).toHaveLength(2);
});
