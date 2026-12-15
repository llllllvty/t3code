import { EnvironmentId, ProviderDriverKind, type AcpRegistrySearchAgent } from "@t3tools/contracts";
import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const actions = vi.hoisted(() => ({
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  canManageProviders: true,
}));
const settingsHooks = vi.hoisted(() => ({
  read: vi.fn(() => ({ providerInstances: {} })),
  mutate: vi.fn(),
  useMutation: vi.fn(),
}));
const preparedAgent = vi.hoisted((): AcpRegistrySearchAgent => ({
  id: "kilo",
  name: "Kilo Code",
  version: "4.2.0",
  description: "Kilo ACP agent",
  authors: ["Kilo"],
  license: "Apache-2.0",
  website: null,
  repository: null,
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
  distribution: "binary",
  integrity: "sha256",
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  squashAtomCommandFailure: () => new Error("The settings update failed."),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: settingsHooks.read as never,
  usePersistEnvironmentProviderInstanceMutation: settingsHooks.useMutation as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const hasScope = (environmentId: EnvironmentId, scope: string) =>
    environmentId === "remote-device" && scope === "providers:manage" && actions.canManageProviders;
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: actions.toast } };
});
vi.mock(import("./AcpRegistrySearchStep"), async (original) => ({
  ...(await original()),
  AcpRegistrySearchStep: ((props: {
    onPrepared: (agent: AcpRegistrySearchAgent) => void;
    onManualConfiguration: () => void;
    onLocalConfiguration: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onPrepared(preparedAgent)}>
        Use Kilo Code
      </button>
      <button type="button" onClick={props.onManualConfiguration}>
        Enter registry agent
      </button>
      <button type="button" onClick={props.onLocalConfiguration}>
        Use local command
      </button>
    </div>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), async (original) => ({
  ...(await original()),
  ProviderWizardAuthenticationStep: (props: {
    environmentId: string;
    instanceId: string;
    onFinish: () => void;
  }) => (
    <section aria-label="Sign-in step">
      {props.environmentId}/{props.instanceId}
      <button type="button" onClick={props.onFinish}>
        Finish sign-in
      </button>
    </section>
  ),
}));

import { CodexGateway } from "./CodexGateway";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";

const remoteEnvironmentId = EnvironmentId.make("remote-device");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dialog = () => (
  <AddProviderInstanceDialog
    open
    environmentId={remoteEnvironmentId}
    environmentLabel="Remote device"
    onOpenChange={actions.onOpenChange}
  />
);
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
const click = (label: string) => act(async () => button(label).click());
const input = (selector: string) => {
  const found = document.querySelector<HTMLInputElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function type(selector: string, value: string) {
  await userEvent.fill(input(selector), value);
  await act(async () => input(selector).blur());
}
const signInStep = () => document.querySelector('[aria-label="Sign-in step"]');

function setup() {
  actions.canManageProviders = true;
  actions.toast.mockReset();
  actions.onOpenChange.mockReset();
  settingsHooks.read.mockReset().mockReturnValue({ providerInstances: {} });
  settingsHooks.mutate.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  settingsHooks.useMutation.mockReset().mockReturnValue(settingsHooks.mutate);
}

describe("AddProviderInstanceDialog environment routing", () => {
  it("discovers gateway models on the chosen machine and saves only checked IDs in selection order", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const listModels = vi.fn().mockResolvedValue({
      models: ["alpha", "beta", "beta", "other", "bad' -c"].map((id) => ({ id, name: id })),
    });
    await using _screen = await render(
      <CodexGateway
        environmentId={remoteEnvironmentId}
        environmentLabel="Remote"
        existingIds={new Set()}
        saving={false}
        onClose={vi.fn()}
        onBack={vi.fn()}
        onSave={onSave}
        listModels={listModels}
      />,
    );
    await type('input[type="url"]', "https://gateway.example.test/v1/");
    await type('input[type="password"]', "synthetic");
    await click("Fetch models");
    expect(listModels).toHaveBeenCalledWith(
      remoteEnvironmentId,
      "codex_custom_gateway",
      expect.objectContaining({ baseUrl: "https://gateway.example.test/v1", apiKey: "synthetic" }),
    );
    const choices = () => [...document.querySelectorAll<HTMLElement>('[role="checkbox"]')];
    expect(choices()).toHaveLength(3);
    expect(button("Add gateway").disabled).toBe(true);
    await act(async () => choices()[1]!.click());
    await type('input[aria-label="Search models"]', "ALP");
    expect(choices()).toHaveLength(1);
    await act(async () => choices()[0]!.click());
    await click("Add gateway");
    expect(onSave).toHaveBeenCalledWith(
      "codex_custom_gateway",
      expect.objectContaining({
        config: expect.objectContaining({
          customModelsOnly: true,
          customModels: ["beta", "alpha"],
          launchArgs: expect.stringContaining('model="beta"'),
        }),
      }),
    );
    listModels.mockResolvedValue({ models: [{ id: "other", name: "Other" }] });
    await click("Refresh models");
    expect(button("Add gateway").disabled).toBe(true);
    await act(async () => choices()[0]!.click());
    await type('input[type="password"]', "changed");
    expect(choices()).toHaveLength(0);
    expect(button("Add gateway").disabled).toBe(true);
    listModels.mockResolvedValue({ error: "private error" });
    await click("Fetch models");
    expect(document.body.textContent).toContain("Could not list models");
    expect(document.body.textContent).not.toContain("private error");
    await type('input[placeholder="gpt-5.4"]', "manual");
    expect(button("Add gateway").disabled).toBe(false);
  });

  it("adds an isolated gateway with a protected key and the requested model", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Custom Gateway");
    await type('input[type="url"]', "https://gateway.example.test/v1/");
    await type('input[type="password"]', "synthetic-gateway-key");
    await type('input[placeholder="gpt-5.4"]', "test-model");
    await click("Add gateway");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    const created = settingsHooks.mutate.mock.calls[0]![0];
    expect(created).toMatchObject({
      operation: "create",
      instanceId: "codex_custom_gateway",
      instance: {
        driver: "codex",
        displayName: "Custom Gateway",
        config: {
          shadowHomePath: expect.stringMatching(/^~\/\.codex-t3\//),
          customModels: ["test-model"],
          launchArgs: expect.stringContaining('base_url="https://gateway.example.test/v1"'),
        },
        environment: [
          { name: "T3_CODEX_GATEWAY_API_KEY", sensitive: true, value: "synthetic-gateway-key" },
        ],
      },
    });
    expect(JSON.stringify(created.instance.config)).not.toContain("synthetic-gateway-key");
  });

  it("rejects unsafe addresses and model argument injection before saving", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Custom Gateway");
    await type('input[type="password"]', "synthetic");
    await type('input[placeholder="gpt-5.4"]', "model");
    await type('input[type="url"]', "https://gateway.example.test/v1?key=bad");
    expect(button("Fetch models").disabled).toBe(true);
    expect(button("Add gateway").disabled).toBe(true);
    await type('input[type="url"]', "http://localhost:8080/v1");
    expect(button("Add gateway").disabled).toBe(false);
    await type('input[placeholder="gpt-5.4"]', "abc' -c bad");
    expect(button("Add gateway").disabled).toBe(true);
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
  });

  it("creates a private Codex login before asking for an API key on the selected host", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Add separate API key provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_2",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex · API key",
        config: {
          setupMode: "existing",
          shadowHomePath: expect.stringMatching(/^~\/\.codex-t3\/[a-z0-9-]+$/i),
        },
      },
    });
    expect(signInStep()?.textContent).toContain("remote-device/codex_2");
  });

  it("chooses an unused identity for another account without replacing configured instances", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: { codex_2: { driver: "codex", enabled: false } },
    });
    await using _screen = await render(dialog());
    await click("Configure manually");
    await click("Next");
    await click("Add instance");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_3",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex",
        config: { setupMode: "existing" },
      },
    });
  });

  it("awaits an atomic create before closing and retains prepared ACP metadata", async () => {
    setup();
    const mutation = deferred<{ readonly _tag: "Success"; readonly value: unknown }>();
    settingsHooks.mutate.mockReturnValueOnce(mutation.promise);
    await using _screen = await render(dialog());
    await click("Show more");
    await click("Use Kilo Code");

    expect(document.body.textContent).toContain("v4.2.0 · binary");
    await click("Continue to sign-in");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        displayName: "Kilo Code",
        config: {
          agentId: "kilo",
          distribution: "auto",
          registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        },
      },
    });
    expect(signInStep()).toBeNull();

    await act(async () => mutation.resolve({ _tag: "Success", value: {} }));
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/acpRegistry_kilo_code");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("creates a local command in the selected environment without a sign-in step", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Show more");
    await click("Use local command");
    await click("Next");
    expect(document.body.textContent).toContain("Executable is required.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();

    await type("#add-provider-acpRegistry-manual-commandPath", "dsh");
    const commandArgs = ["--profile", "acp", " literal $(value) ; ", ""];
    for (const [index, argument] of commandArgs.entries()) {
      await click("Add argument");
      if (argument) await type(`input[aria-label="Argument ${index + 1}"]`, argument);
    }
    await click("Add variable");
    await type('input[aria-label="Environment variable name 1"]', "DSH_PROFILE");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Mark environment variable DSH_PROFILE as sensitive"]',
        )!
        .click(),
    );
    await type('input[aria-label="Environment variable value 1"]', "work");
    await click("Next");
    await type("#add-provider-label", "Deepseek Harness");
    await click("Add instance");

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_deepseek_harness",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Deepseek Harness",
        config: { source: "local", commandPath: "dsh", commandArgs },
        environment: [
          expect.objectContaining({ name: "DSH_PROFILE", value: "work", sensitive: false }),
        ],
      },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(signInStep()).toBeNull();
  });
});
