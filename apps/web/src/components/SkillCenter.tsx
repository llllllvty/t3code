import { T, useGT, Var } from "gt-react";
import * as Schema from "effect/Schema";
import * as Cause from "effect/Cause";
import { useState } from "react";
import {
  T3SkillError,
  AuthSettingsWriteScope,
  type T3Skill,
  type T3SkillRequest,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sharedForkExchanges } from "@t3tools/shared/orchestrationV2Timeline";
import { useProjects, useThreadProjection } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { useEnvironmentScope } from "../state/session";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { serverEnvironment } from "../state/server";
import { useSummaryModels } from "./chat/SharedForkModel";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogFooter,
} from "./ui/dialog";

type Props = {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  threadId: ThreadId | null;
  initial: "library" | "learn";
  close: () => void;
  insert?: (text: string) => boolean;
};
const field =
  "block w-full min-w-0 rounded-md border bg-background px-2.5 py-2 text-sm font-normal text-foreground focus-visible:outline-ring";
const blank = (projectId: ProjectId | null): T3Skill => ({
  name: "",
  instructions: "",
  description: "",
  enabled: true,
  projectId,
});

export function SkillCenterButton({ environmentId }: { environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const allowed = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return (
    <>
      <Button type="button" variant="outline" disabled={!allowed} onClick={() => setOpen(true)}>
        <T>Manage skills</T>
      </Button>
      {open && (
        <SkillCenter
          key={environmentId}
          environmentId={environmentId}
          projectId={null}
          threadId={null}
          initial="library"
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

const isSkillError = Schema.is(T3SkillError);

function useSkillCenterData({ environmentId, projectId, threadId }: Props) {
  const query = useEnvironmentQuery(
    serverEnvironment.skillList({ environmentId, input: { action: "list" } }),
  );
  const request = useAtomCommand(serverEnvironment.skills);
  const { environments } = useEnvironments();
  const projects = useProjects();
  const projection = useThreadProjection(
    threadId ? scopeThreadRef(environmentId, threadId) : null,
  )?.projection;
  const targets = environments
    .filter(
      (e) =>
        e.environmentId !== environmentId &&
        e.connection.phase === "connected" &&
        e.entry.target._tag === "SshConnectionTarget",
    )
    .map(({ label, environmentId }) => ({ label, environmentId }));
  const current = environments.find((e) => e.environmentId === environmentId);

  const models = useSummaryModels(environmentId, projectId, []);
  return {
    query: {
      data: query.data,
      error: query.error,
      isPending: query.isPending,
      refresh: query.refresh,
    },
    request,
    projects,
    projection,
    targets,
    models,
    machineLabel: current?.label,
  };
}

export function SkillCenter(props: Props) {
  const data = useSkillCenterData(props);
  return <SkillCenterView {...props} {...data} />;
}

export function SkillCenterView({
  environmentId,
  projectId,
  initial,
  close,
  insert,
  query,
  request,
  projects,
  projection,
  targets,
  models,
  machineLabel,
}: Props & ReturnType<typeof useSkillCenterData>) {
  const gt = useGT();
  const [view, setView] = useState<"library" | "learn" | "edit" | "copy" | "delete">(initial);
  const [search, setSearch] = useState("");
  const [previous, setPrevious] = useState<T3Skill | null>(null);
  const [skill, setSkill] = useState(() => blank(projectId));
  const [machine, setMachine] = useState<EnvironmentId | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [source, setSource] = useState(() =>
    projection
      ? sharedForkExchanges(projection.runs, projection.turnItems, 0, projection.messages)
          .slice(-3)
          .map((p) => "User: " + p.question + "\nAssistant: " + p.answer)
          .join("\n\n")
          .slice(-24000)
      : "",
  );
  const [modelId, setModelId] = useState("");
  const target = targets.find((e) => e.environmentId === machine);
  const destination = view === "copy" ? target?.environmentId : environmentId;
  const scopeProjects = projects.filter((p) => p.environmentId === destination);
  const unavailableProject =
    skill.projectId !== null && !scopeProjects.some((p) => p.id === skill.projectId);
  const title = (id: ProjectId | null) =>
    id
      ? (projects.find((p) => p.environmentId === environmentId && p.id === id)?.title ??
        gt`Unavailable project`)
      : gt`Global`;
  const library = (query.data?.skills ?? []).filter(
    (item) =>
      (!insert || !item.projectId || item.projectId === projectId) &&
      [item.name, item.description, title(item.projectId)]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  function start(next: typeof view, item: T3Skill | null = null) {
    setView(next);
    setPrevious(item);
    setSkill(next === "copy" && item ? { ...item, projectId: null } : (item ?? blank(projectId)));
    setError("");
    setNotice("");
    setMachine(null);
  }
  async function perform(input: T3SkillRequest, id = environmentId) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request({ environmentId: id, input });
      if (result._tag === "Failure") {
        const cause = Cause.squash(result.cause);
        setError(
          isSkillError(cause)
            ? cause.message
            : gt`Request failed. Check permissions and the T3 server version on the selected machine.`,
        );
        return;
      }
      if (input.action === "learn") {
        if (!result.value.draft) {
          setError(gt`No draft returned.`);
          return;
        }
        setSkill({ ...skill, instructions: result.value.draft });
        setView("edit");
        setNotice(gt`Draft only. Review and name the skill before saving.`);
        return;
      }
      start("library");
      if (id === environmentId) query.refresh();
      setNotice(
        id !== environmentId
          ? gt`Copied to ${{ machine: target?.label ?? "" }}`
          : input.action === "remove"
            ? gt`Skill deleted.`
            : gt`Skill saved.`,
      );
    } finally {
      setBusy(false);
    }
  }
  const scope = (
    <label className="block space-y-1 text-xs font-medium">
      <T>Scope</T>
      <select
        className={field}
        value={skill.projectId ?? ""}
        onChange={(e) =>
          setSkill({
            ...skill,
            projectId: scopeProjects.find((p) => p.id === e.target.value)?.id ?? null,
          })
        }
      >
        <option value="">
          <T>Global · All projects on this machine</T>
        </option>
        {unavailableProject && (
          <option
            disabled
            value={skill.projectId ?? ""}
          >{gt`Unavailable project · Choose a scope`}</option>
        )}
        {scopeProjects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title} · {p.workspaceRoot}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="sm:max-w-2xl" onKeyDown={(e) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>
            {view === "library"
              ? gt`T3 Skills`
              : view === "copy"
                ? gt`Copy skill`
                : view === "learn"
                  ? gt`Learn from conversation`
                  : view === "delete"
                    ? gt`Delete skill?`
                    : previous
                      ? gt`Edit skill`
                      : gt`New skill`}
          </DialogTitle>
          <DialogDescription>
            {machineLabel} ·{" "}
            {view === "library"
              ? insert
                ? gt`Insert a skill into your draft only when you need it.`
                : gt`Manage global and project skills. Type /t3-skills in chat to use one.`
              : view === "learn"
                ? gt`Only the text below is sent to the model you select. This uses quota.`
                : gt`Changes apply to future uses.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <fieldset disabled={busy} className="min-w-0 space-y-4 text-sm">
            {notice && (
              <p role="status" className="text-success-foreground">
                {notice}
              </p>
            )}
            {(error || query.error) && (
              <p role="alert" className="text-error-foreground">
                {error || query.error}
              </p>
            )}
            {view === "library" && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label={gt`Search skills`}
                    placeholder={gt`Search skills`}
                    className={field + " flex-1 basis-40"}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {insert && (
                    <Button type="button" variant="outline" onClick={() => start("learn")}>
                      <T>Learn</T>
                    </Button>
                  )}
                  <Button type="button" onClick={() => start("edit")}>
                    <T>New skill</T>
                  </Button>
                </div>
                {!library.length && (
                  <div className="rounded-lg border border-dashed px-4 py-8 text-center text-muted-foreground">
                    {query.isPending
                      ? gt`Loading skills…`
                      : search
                        ? gt`No matches.`
                        : gt`No T3 skills here yet. Create one or use /t3-learn in a chat.`}
                  </div>
                )}
                {library.map((item) => (
                  <div
                    key={JSON.stringify([item.projectId, item.name])}
                    className="space-y-2 rounded-xl border p-3"
                  >
                    <div className="flex items-center gap-2">
                      <strong className="min-w-0 flex-1 truncate">{item.name}</strong>
                      <span className="max-w-48 truncate rounded-md bg-muted px-2 py-1 text-xs">
                        {title(item.projectId)}
                      </span>
                      <label className="flex items-center gap-1 text-xs">
                        <input
                          type="checkbox"
                          checked={item.enabled}
                          onChange={() =>
                            void perform({
                              action: "save",
                              previous: item,
                              skill: { ...item, enabled: !item.enabled },
                            })
                          }
                        />
                        <T>Enabled</T>
                      </label>
                    </div>
                    <p className="line-clamp-2 whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                      {item.description || item.instructions}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {insert && (
                        <Button
                          type="button"
                          size="compact"
                          disabled={!item.enabled}
                          onClick={() => {
                            if (insert(item.instructions)) close();
                            else setError(gt`Cannot insert into this draft.`);
                          }}
                        >
                          <T>Insert</T>
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="compact"
                        variant="outline"
                        onClick={() => start("edit", item)}
                      >
                        <T>Edit</T>
                      </Button>
                      <Button
                        type="button"
                        size="compact"
                        variant="outline"
                        onClick={() => start("copy", item)}
                      >
                        <T>Copy to SSH</T>
                      </Button>
                      <Button
                        type="button"
                        size="compact"
                        variant="ghost"
                        className="ml-auto"
                        onClick={() => start("delete", item)}
                      >
                        <T>Delete</T>
                      </Button>
                    </div>
                  </div>
                ))}
              </>
            )}
            {view === "delete" && (
              <p>
                <T>
                  Remove{" "}
                  <strong>
                    <Var>{skill.name}</Var>
                  </strong>{" "}
                  from <Var>{title(skill.projectId)}</Var>? Copies on other machines will be kept.
                </T>
              </p>
            )}
            {view === "copy" && (
              <>
                <p>
                  <T>
                    Copy{" "}
                    <strong>
                      <Var>{skill.name}</Var>
                    </strong>{" "}
                    once. Existing skills will not be overwritten.
                  </T>
                </p>
                <label className="block space-y-1 text-xs font-medium">
                  <T>SSH machine</T>
                  <select
                    className={field}
                    value={target?.environmentId ?? ""}
                    onChange={(e) => {
                      setMachine(
                        targets.find((t) => t.environmentId === e.target.value)?.environmentId ??
                          null,
                      );
                      setSkill({ ...skill, projectId: null });
                    }}
                  >
                    <option value="">
                      {targets.length ? gt`Select a machine` : gt`No connected SSH machines`}
                    </option>
                    {targets.map((t) => (
                      <option key={t.environmentId} value={t.environmentId}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {(view === "edit" || view === "copy") && (
              <label className="block space-y-1 text-xs font-medium">
                <T>Name</T>
                <input
                  className={field}
                  value={skill.name}
                  maxLength={80}
                  onChange={(e) => setSkill({ ...skill, name: e.target.value })}
                />
              </label>
            )}
            {(view === "edit" || view === "learn" || target) && scope}
            {view === "edit" && (
              <>
                <label className="block space-y-1 text-xs font-medium">
                  <T>Description</T>
                  <input
                    className={field}
                    maxLength={300}
                    value={skill.description}
                    onChange={(e) => setSkill({ ...skill, description: e.target.value })}
                  />
                </label>
                <label className="block space-y-1 text-xs font-medium">
                  <T>Instructions · Markdown</T>
                  <textarea
                    className={field + " min-h-52 resize-y"}
                    maxLength={32000}
                    value={skill.instructions}
                    onChange={(e) => setSkill({ ...skill, instructions: e.target.value })}
                  />
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={skill.enabled}
                    onChange={(e) => setSkill({ ...skill, enabled: e.target.checked })}
                  />
                  <T>Enabled</T>
                </label>
              </>
            )}
            {view === "learn" && (
              <>
                <label className="block space-y-1 text-xs font-medium">
                  <T>Source · Up to three recent completed turns or your own notes</T>
                  <textarea
                    className={field + " min-h-48 resize-y"}
                    maxLength={24000}
                    value={source}
                    onChange={(e) => setSource(e.target.value)}
                  />
                </label>
                <LearnModel
                  models={models}
                  projectId={projectId}
                  source={source.trim()}
                  modelId={modelId}
                  select={setModelId}
                  run={perform}
                  busy={busy}
                />
              </>
            )}
          </fieldset>
        </DialogPanel>
        <DialogFooter>
          {view === "library" ? (
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              <T>Close</T>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => start("library")}
            >
              <T>Back</T>
            </Button>
          )}
          {view === "delete" && previous && (
            <Button
              type="button"
              disabled={busy}
              onClick={() => void perform({ action: "remove", previous })}
            >
              <T>Delete skill</T>
            </Button>
          )}
          {(view === "edit" || view === "copy") && (
            <Button
              type="button"
              disabled={
                busy ||
                !destination ||
                unavailableProject ||
                !skill.name.trim() ||
                !skill.instructions.trim() ||
                skill.instructions.length > 32000
              }
              onClick={() =>
                void perform(
                  {
                    action: "save",
                    skill: {
                      ...skill,
                      name: skill.name.trim(),
                      instructions: skill.instructions.trim(),
                    },
                    previous: view === "copy" ? null : previous,
                  },
                  destination,
                )
              }
            >
              {view === "copy" ? gt`Copy skill` : gt`Save skill`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function LearnModel({
  models,
  projectId,
  source,
  modelId,
  select,
  run,
  busy,
}: {
  models: ReturnType<typeof useSummaryModels>;
  projectId: ProjectId | null;
  source: string;
  modelId: string;
  select: (id: string) => void;
  run: (input: T3SkillRequest) => Promise<void>;
  busy: boolean;
}) {
  const gt = useGT();
  const options = models.map((m) => ({
    ...m,
    id: JSON.stringify([m.selection.instanceId, m.selection.model]),
  }));
  const selected = options.find((m) => m.id === modelId);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 basis-52 space-y-1 text-xs font-medium">
        <T>Model</T>
        <select
          className={field}
          value={selected?.id ?? ""}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">
            <T>Select a model</T>
          </option>
          {options.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <Button
        type="button"
        disabled={busy || !selected || !source}
        onClick={() => {
          if (selected)
            void run({ action: "learn", projectId, source, modelSelection: selected.selection });
        }}
      >
        {busy ? gt`Generating…` : gt`Generate draft`}
      </Button>
    </div>
  );
}
