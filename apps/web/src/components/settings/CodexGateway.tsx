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
import { MAX_CUSTOM_MODEL_LENGTH } from "../../modelSelection";
import { Checkbox } from "../ui/checkbox";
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

function validModel(id: string) {
  return id.length <= MAX_CUSTOM_MODEL_LENGTH && /^[a-zA-Z0-9_./:@+-]+$/.test(id);
}

// Quote a whole -c value for the CLI tokenizer, retaining the inner TOML string quotes.
function gatewayConfig(baseUrl: string, models: string[]) {
  const provider = `{name="Custom Gateway",base_url=${JSON.stringify(baseUrl)},env_key="${gatewayKeyName}",wire_api="responses"}`;
  return {
    setupMode: "existing",
    shadowHomePath: `~/.codex-t3/${randomUUID()}`,
    launchArgs: `-c 'model_provider="t3_gateway"' -c 'model_providers.t3_gateway=${provider}' -c 'model=${JSON.stringify(models[0])}'`,
    customModelsOnly: true,
    customModels: models,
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
  listModels = checkTextGeneratorConfig,
}: {
  environmentId: EnvironmentId;
  environmentLabel: string;
  existingIds: ReadonlySet<string>;
  saving: boolean;
  onClose: () => void;
  onBack: () => void;
  listModels?: typeof checkTextGeneratorConfig;
  onSave: (id: ProviderInstanceId, instance: ProviderInstanceConfig) => Promise<void>;
}) {
  const gt = useGT();
  const [name, setName] = useState("Custom Gateway");
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [checking, setChecking] = useState(false);
  const [available, setAvailable] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState("");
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
  const models = available.length ? selected : validModel(slug) ? [slug] : [];
  const visible = available.filter((item) =>
    item.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const busy = checking || saving;
  const canLoad = !!baseUrl && !!apiKey && !busy;
  const ready = canLoad && !!name.trim() && models.length > 0;
  function resetModels() {
    setAvailable([]);
    setSelected([]);
    setSearch("");
    setResult(null);
  }
  async function fetchModels() {
    if (!canLoad || !baseUrl) return;
    setChecking(true);
    try {
      const response = await listModels(environmentId, id, {
        kind: "openaiCompatible",
        baseUrl,
        apiKey,
        enabled: true,
      });
      if ("error" in response) {
        setResult(gt`Could not list models. Check the URL, key and /models support.`);
        return;
      }
      const ids = new Set(response.models.map((entry) => entry.id));
      const usable = [...ids].filter(validModel);
      if (usable.length) setModel("");
      setAvailable(usable);
      setSearch("");
      setSelected(
        (available.length ? selected : [slug]).filter((item) => validModel(item) && ids.has(item)),
      );
      setResult(
        !usable.length
          ? gt`No supported model IDs returned. Enter a model ID manually.`
          : usable.length < ids.size
            ? gt`Some unsupported model IDs were hidden.`
            : null,
      );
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
          <fieldset disabled={busy} className="grid min-w-0 gap-3 text-sm">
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
                onChange={(event) => {
                  resetModels();
                  setAddress(event.target.value);
                }}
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
                onChange={(event) => {
                  resetModels();
                  setKey(event.target.value);
                }}
              />
            </label>
            {available.length ? (
              <div className="grid min-w-0 gap-2">
                <div className="flex items-center justify-between">
                  <span role="status">{gt`${{ count: selected.length }} selected`}</span>
                  <Button variant="ghost" size="sm" onClick={resetModels}>
                    <T>Enter manually</T>
                  </Button>
                </div>
                <Input
                  aria-label={gt`Search models`}
                  placeholder={gt`Search models`}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                <div className="max-h-48 overflow-y-auto rounded-md border p-1">
                  {visible.map((item) => (
                    <label
                      key={item}
                      className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-muted"
                    >
                      <Checkbox
                        checked={selected.includes(item)}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          setSelected((previous) =>
                            checked
                              ? [...previous, item]
                              : previous.filter((value) => value !== item),
                          )
                        }
                      />
                      <span className="min-w-0 break-all">{item}</span>
                      {selected[0] === item && (
                        <span className="ml-auto text-xs text-muted-foreground">
                          <T>Default</T>
                        </span>
                      )}
                    </label>
                  ))}
                  {!visible.length && (
                    <p className="p-2">
                      <T>No matching models</T>
                    </p>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    The first model you select is the default. Choose models that support the
                    Responses API.
                  </T>
                </p>
              </div>
            ) : (
              <>
                <label className="grid gap-1.5">
                  <T>Model ID (manual)</T>
                  <Input
                    placeholder="gpt-5.4"
                    spellCheck={false}
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                  />
                </label>
                {model && !validModel(slug) && (
                  <p role="alert">
                    <T>Enter a model ID without spaces or quotes.</T>
                  </p>
                )}
              </>
            )}
            {(result || !available.length) && (
              <p role="status" className="text-xs text-muted-foreground">
                {result ??
                  gt`Fetch models from /models or enter an ID manually. No chat message is sent.`}
              </p>
            )}
          </fieldset>
        </WizardPanel>
        <WizardFooter
          leading={
            <Button variant="ghost" disabled={busy} onClick={onBack}>
              <T>Back</T>
            </Button>
          }
        >
          <Button variant="outline" disabled={!canLoad} onClick={() => void fetchModels()}>
            {checking ? gt`Loading…` : available.length ? gt`Refresh models` : gt`Fetch models`}
          </Button>
          <Button
            disabled={!ready}
            onClick={() => {
              if (!ready || !baseUrl) return;
              void onSave(id, {
                driver: ProviderDriverKind.make("codex"),
                displayName: name.trim(),
                enabled: true,
                config: gatewayConfig(baseUrl, models),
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
