import { useState } from "react";
import { T, useGT } from "gt-react";
import {
  type EnvironmentId,
  ProviderInstanceEnvironmentVariableName,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  ProviderDriverKind,
} from "@t3tools/contracts";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { checkTextGeneratorConfig } from "../../textGenerators";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Input } from "../ui/input";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../ui/wizard";

export const gatewayKeyName = ProviderInstanceEnvironmentVariableName.make(
  "T3_CODEX_GATEWAY_API_KEY",
);

function gatewayUrl(input: string) {
  if (!URL.canParse(input)) return null;
  const url = new URL(input);
  if (
    url.username ||
    url.password ||
    input.includes("?") ||
    input.includes("#") ||
    input.length > 2048
  )
    return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  return url.href.replace(/\/+$/, "").replaceAll("'", "%27");
}

// Quote a whole -c value for the CLI tokenizer, retaining the inner TOML string quotes.
function gatewayConfig(baseUrl: string, model: string) {
  const provider = `{name="Custom Gateway",base_url=${JSON.stringify(baseUrl)},env_key="${gatewayKeyName}",wire_api="responses"}`;
  return {
    setupMode: "existing",
    shadowHomePath: `~/.codex-t3/${randomUUID()}`,
    launchArgs: `-c 'model_provider="t3_gateway"' -c 'model_providers.t3_gateway=${provider}' -c 'model=${JSON.stringify(model)}'`,
    customModels: [model],
  };
}

export function CodexGateway({
  environmentId,
  environmentLabel,
  existingIds,
  saving,
  onClose,
  onBack,
  onSave,
}: {
  environmentId: EnvironmentId;
  environmentLabel: string;
  existingIds: ReadonlySet<string>;
  saving: boolean;
  onClose: () => void;
  onBack: () => void;
  onSave: (id: ProviderInstanceId, instance: ProviderInstanceConfig) => Promise<void>;
}) {
  const gt = useGT();
  const [name, setName] = useState("Custom Gateway");
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const id = ProviderInstanceId.make(
    deriveAvailableInstanceId(
      (label) => deriveInstanceId("codex", label) || "codex_gateway",
      name,
      existingIds,
    ),
  );
  const baseUrl = gatewayUrl(address.trim());
  const apiKey = key.trim();
  const slug = model.trim();
  const validModel = /^[a-zA-Z0-9_./:@+-]+$/.test(slug);
  const busy = checking || saving;
  const ready = !!name.trim() && !!baseUrl && !!apiKey && validModel && !busy;
  async function test() {
    if (!ready || !baseUrl) return;
    setChecking(true);
    setResult(null);
    try {
      const response = await checkTextGeneratorConfig(environmentId, id, {
        kind: "openaiCompatible",
        baseUrl,
        apiKey,
        enabled: true,
      });
      if ("error" in response)
        setResult(gt`Could not list models. Check the URL, key and /models support.`);
      else if (response.models.some((entry) => entry.id === slug))
        setResult(gt`Connected. The gateway lists this model.`);
      else setResult(gt`Connected, but the gateway did not list this model.`);
    } finally {
      setChecking(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <WizardPopup>
        <WizardHeader
          title={gt`Custom Gateway`}
          description={gt`Add a separate Codex provider on ${{ host: environmentLabel }}. Requires the OpenAI Responses API.`}
        />
        <WizardPanel>
          <fieldset disabled={busy} className="grid gap-4 text-sm" onChange={() => setResult(null)}>
            <label className="grid gap-1.5">
              <T>Provider name</T>
              <Input value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <label className="grid gap-1.5">
              <T>Base URL</T>
              <Input
                type="url"
                placeholder="https://gateway.example.com/v1"
                autoComplete="off"
                spellCheck={false}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
            </label>
            {address && !baseUrl && (
              <p role="alert">
                <T>Use HTTPS or local HTTP without credentials, query parameters or fragments.</T>
              </p>
            )}
            <label className="grid gap-1.5">
              <T>API key</T>
              <Input
                type="password"
                autoComplete="new-password"
                value={key}
                onChange={(event) => setKey(event.target.value)}
              />
            </label>
            <label className="grid gap-1.5">
              <T>Model</T>
              <Input
                placeholder="gpt-5.4"
                spellCheck={false}
                value={model}
                onChange={(event) => setModel(event.target.value)}
              />
            </label>
            {model && !validModel && (
              <p role="alert">
                <T>Enter a model ID without spaces or quotes.</T>
              </p>
            )}
            <p role="status" className="text-xs text-muted-foreground">
              {result ?? gt`Test connection checks /models without sending a chat message.`}
            </p>
          </fieldset>
        </WizardPanel>
        <WizardFooter
          leading={
            <Button variant="ghost" disabled={busy} onClick={onBack}>
              <T>Back</T>
            </Button>
          }
        >
          <Button variant="outline" disabled={!ready} onClick={() => void test()}>
            {checking ? gt`Testing…` : gt`Test connection`}
          </Button>
          <Button
            disabled={!ready}
            onClick={() => {
              if (!ready || !baseUrl) return;
              void onSave(id, {
                driver: ProviderDriverKind.make("codex"),
                displayName: name.trim(),
                enabled: true,
                config: gatewayConfig(baseUrl, slug),
                environment: [{ name: gatewayKeyName, value: apiKey, sensitive: true }],
              });
            }}
          >
            <T>Add gateway</T>
          </Button>
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}
