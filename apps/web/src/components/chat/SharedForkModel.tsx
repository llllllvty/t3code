import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ThreadId,
  type ProjectId,
  type ModelSelection,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentProviders } from "../../state/environments";
import { useTextGenerationTargets } from "../../textGenerators";
import { getTextGenerationModelOptionsByInstance } from "../../modelSelection";
import { Select, SelectPopup, SelectTrigger, SelectItem } from "../ui/select";

export function useSummaryModels(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  selections: readonly (ModelSelection | null | undefined)[],
) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const { entries, providers: targets } = useTextGenerationTargets({
    environmentId,
    projectId,
    settings,
    providers: providers.filter(
      (p) =>
        p.supportsTextGeneration !== false &&
        ["codex", "antigravity", "claudeAgent"].includes(p.driver),
    ),
    selections,
  });
  const options = getTextGenerationModelOptionsByInstance(settings, targets);
  return entries
    .filter((e) => e.enabled && e.isAvailable)
    .flatMap((entry) =>
      (options.get(entry.instanceId) ?? [])
        .filter((m) => !m.isUnavailable)
        .map((m) => ({
          selection: createModelSelection(entry.instanceId, m.slug),
          label: entry.displayName + " · " + m.name,
        })),
    );
}

export function SharedForkModel({
  environmentId,
  groupId,
  projectId = null,
}: {
  environmentId: EnvironmentId;
  groupId?: ThreadId;
  projectId?: ProjectId | null;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const save = useUpdateEnvironmentSettings(environmentId);
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);

  const base = settings.sharedForkSummaryModel;
  const override = groupId ? settings.sharedForkSummaryOverrides[groupId] : undefined;
  const models = useSummaryModels(environmentId, projectId, [
    base,
    override === "original" ? null : override,
  ]);
  const key = (selection: ModelSelection) =>
    JSON.stringify([selection.instanceId, selection.model]);
  const describe = (model: ModelSelection) =>
    models.find((item) => key(item.selection) === key(model))?.label ??
    gt`Unavailable · ${{ model: model.model }}`;
  const original = gt`Full text`;
  const selected = groupId ? override : (base ?? "original");
  const value =
    selected === undefined ? "inherit" : selected === "original" ? "original" : key(selected);
  const inherit = gt`Use default` + " · " + (base ? describe(base) : original);
  return (
    <Select
      value={value}
      disabled={!allowed}
      onValueChange={(next) => {
        if (!next) return;
        const selection = models.find((item) => key(item.selection) === next)?.selection;
        if (!selection && next !== "inherit" && next !== "original") return;
        if (groupId)
          save({
            sharedForkSummaryOverrides: {
              [groupId]: selection ?? (next === "inherit" ? null : "original"),
            },
          });
        else save({ sharedForkSummaryModel: selection ?? null });
      }}
    >
      <SelectTrigger
        aria-label={groupId ? gt`Group summary model` : gt`Default shared fork model`}
        className="max-w-full min-w-0 sm:max-w-72"
      >
        <span className="truncate">
          {selected === undefined
            ? inherit
            : selected === "original"
              ? original
              : describe(selected)}
        </span>
      </SelectTrigger>
      <SelectPopup>
        {groupId && <SelectItem value="inherit">{inherit}</SelectItem>}
        <SelectItem value="original">{original}</SelectItem>
        {models.map((item) => (
          <SelectItem key={key(item.selection)} value={key(item.selection)}>
            {item.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
