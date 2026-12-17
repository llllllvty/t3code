import {
  EnvironmentId,
  NodeId,
  ThreadId,
  ProviderThreadId,
  ProviderTurnId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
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

it("opens performance details and separates provider totals from the last request", async () => {
  const id = ProviderThreadId.make("active");
  await using screen = await render(
    <ComposerUsageMeter
      environmentId={EnvironmentId.make("local")}
      providerInstanceId={ProviderInstanceId.make("codex")}
      model="gpt-5"
      providers={[]}
      sources={[]}
      threadRef={null}
      runId={null}
      providerThreadId={id}
      contextWindow={null}
      turns={[
        {
          id: ProviderTurnId.make("turn"),
          providerThreadId: id,
          nodeId: NodeId.make("node"),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          startedAt: DateTime.makeUnsafe(10000),
          completedAt: DateTime.makeUnsafe(20000),
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 500,
            cachedInputTokens: 400,
            outputTokens: 250,
            reasoningTokens: 120,
          },
          tokenUsage: { usedTokens: 33, outputTokens: 17, updatedAt: "2026-12-17T00:00:00Z" },
        },
      ]}
    />,
  );
  await screen.getByRole("button", { name: "Context window and usage limits" }).click();
  await expect.element(page.getByText("25 tokens/s")).toBeVisible();
  await expect.element(page.getByText("120", { exact: true })).toBeVisible();
  await expect.element(page.getByText("130", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Turn tokens")).toBeVisible();
  await expect.element(page.getByText("Last request tokens")).not.toBeInTheDocument();
});

it("opens the same usage popup from the waiting status without showing a fake zero rate", async () => {
  const environmentId = EnvironmentId.make("local");
  await using screen = await render(
    <ComposerUsageMeter
      environmentId={environmentId}
      providerInstanceId={ProviderInstanceId.make("antigravity")}
      model="gemini-4-neon"
      providers={[]}
      sources={[]}
      threadRef={{ environmentId, threadId: ThreadId.make("waiting") }}
      runId="running"
      providerThreadId={null}
      turns={[]}
      contextWindow={null}
    />,
  );
  expect(screen.container.textContent).not.toContain("tokens/s");
  await screen.getByText(/^Waiting/).click();
  await expect.element(page.getByText("Cache hit rate")).toBeVisible();
});
