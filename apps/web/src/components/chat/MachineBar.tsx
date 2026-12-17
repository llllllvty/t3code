import { MachineFilesDialog } from "./MachineFilesDialog";
import { T, useGT, Var } from "gt-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  AuthOrchestrationOperateScope,
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { createContext, use, useLayoutEffect, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { isDesktopLocalConnectionTarget } from "../../connection/desktopLocal";
import { useAddProjectTargets } from "../../hooks/useAddProjectTargets";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironment, useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { openAddProjectToMachine } from "../AddProjectToMachineDialog";
import { useLogicalProjectEnvironments } from "../../hooks/useLogicalProjectEnvironments";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { RenameEnvironmentDialog } from "../settings/RenameEnvironmentDialog";
import { MachineTrigger } from "./SshAgentAccess";
import { AddEnvironmentDialog } from "../settings/AddEnvironmentDialog";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";

export interface MachineContext {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  scratchDraft: boolean;
  onDraftChange: ((id: EnvironmentId) => void) | undefined;
  automatic: boolean;
}

// The workspace owns the bar and SSH dialog. Only the foreground chat supplies draft actions.
export const RegisterMachineContext = createContext<
  ((value: MachineContext | null) => void) | null
>(null);

export function useMachineContext(context: MachineContext | null) {
  const register = use(RegisterMachineContext);
  const { environmentId, projectId, scratchDraft, onDraftChange, automatic } = context ?? {};
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the foreground draft before the workspace bar accepts input.
  useLayoutEffect(() => {
    if (!register || !environmentId) return;
    register({
      environmentId,
      projectId: projectId ?? null,
      scratchDraft: !!scratchDraft,
      onDraftChange,
      automatic: !!automatic,
    });
    return () => register(null);
  }, [register, environmentId, projectId, scratchDraft, onDraftChange, automatic]);
}

export function MachineBar({ context }: { context: MachineContext | null }) {
  const { environmentId, automatic, onDraftChange } = context ?? {};
  const { environments } = useEnvironments();
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const projects = useProjects();
  const activeProject =
    projects.find((p) => p.environmentId === environmentId && p.id === context?.projectId) ?? null;
  const projectEnvironments = useLogicalProjectEnvironments(
    activeProject,
    context?.scratchDraft ?? false,
  );
  const threads = useQuietThreadShells();
  const addTargets = useAddProjectTargets(activeProject, projectEnvironments);
  const newThread = useNewThreadHandler();
  const gt = useGT();
  const navigate = useNavigate();
  const primaryId = usePrimaryEnvironmentId();
  const [renaming, setRenaming] = useState<EnvironmentId | null>(null);
  const [files, setFiles] = useState<EnvironmentId | null>(null);
  const renameTarget = useEnvironment(renaming);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!window.desktopBridge && environments.length < 2) return null;
  const running = new Map<EnvironmentId, number>();
  for (const thread of threads) {
    if (thread.runtime?.status === "running" && !thread.deletedAt && !thread.archivedAt) {
      running.set(thread.environmentId, (running.get(thread.environmentId) ?? 0) + 1);
    }
  }

  return (
    <div
      data-machine-bar=""
      role="group"
      aria-label={gt`Machines`}
      className="drag-region absolute inset-x-0 top-0 z-20 flex h-[var(--workspace-topbar-height)] items-center gap-2 border-b bg-background text-xs"
    >
      <span className="hidden shrink-0 text-sm font-medium sm:block">
        <T>Workspace</T>
      </span>
      {automatic && (
        <span className="shrink-0 text-muted-foreground">
          <T>Auto balance</T>
        </span>
      )}
      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto [-webkit-app-region:no-drag]">
        {environments.map((machine) => {
          const id = machine.environmentId;
          const target = machine.entry.target;
          const current = id === environmentId;
          const phase = machine.entry.enabled ? machine.connection.phase : "disabled";
          const online = phase === "connected";
          const state = online ? "Online" : phase.charAt(0).toUpperCase() + phase.slice(1);
          const canRun = online && operable.has(id);
          const count = running.get(id);
          const transport =
            target._tag === "SshConnectionTarget"
              ? "SSH"
              : isDesktopLocalConnectionTarget(target)
                ? "WSL"
                : window.desktopBridge && target._tag === "PrimaryConnectionTarget"
                  ? "Local"
                  : null;
          const destinations = projects.filter(
            (p) =>
              p.environmentId === id &&
              !p.archivedAt &&
              !isScratchProject(p, machine.serverConfig?.scratchWorkspaceRoot),
          );
          const hasProject = projectEnvironments.some(
            (p) =>
              p.environmentId === id &&
              (p.projectId === null ||
                projects.some(
                  (d) => d.environmentId === id && d.id === p.projectId && !d.archivedAt,
                )),
          );
          const canClone = addTargets.some((t) => t.environmentId === id);
          return (
            <Menu key={id}>
              <MachineTrigger
                source={
                  window.desktopBridge && primaryId !== id && target._tag === "SshConnectionTarget"
                    ? primaryId
                    : null
                }
                target={id}
                selected={!!current && !automatic}
                online={online}
                rename={() => setRenaming(id)}
                browse={() => setFiles(id)}
              >
                <EnvironmentMachineIcon
                  kind={resolveEnvironmentMachineKind(machine.serverConfig ?? null)}
                  className="size-3.5"
                />
                <span className="max-w-44 truncate">{machine.label}</span>
                {transport && <span className="text-muted-foreground">{transport}</span>}
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    online
                      ? "bg-success"
                      : phase === "connecting" || phase === "reconnecting"
                        ? "bg-warning"
                        : phase === "error"
                          ? "bg-error"
                          : "bg-muted-foreground/50",
                  )}
                />
                {state}
                {online && count ? gt` · ${{ count }} running` : ""}
              </MachineTrigger>
              <MenuPopup align="start" className="w-72">
                <div className="px-2 py-1.5 text-xs text-muted-foreground wrap-anywhere">
                  {machine.label} · {state}
                </div>
                {canRun && onDraftChange && hasProject && (!current || automatic) && (
                  <MenuItem onClick={() => onDraftChange(id)}>
                    <T>Run this draft here</T>
                  </MenuItem>
                )}
                {canRun ? (
                  <>
                    <div className="px-2 py-1.5 text-xs font-medium">
                      <T>New thread on this machine</T>
                    </div>
                    {destinations.map((p) => (
                      <MenuItem
                        key={p.id}
                        onClick={() =>
                          void newThread(scopeProjectRef(id, p.id), { manualEnvironment: true })
                        }
                      >
                        <div className="min-w-0">
                          <div className="truncate">{p.title}</div>
                          <div className="wrap-anywhere text-xs text-muted-foreground">
                            {p.workspaceRoot}
                          </div>
                        </div>
                      </MenuItem>
                    ))}
                    {activeProject && canClone && (
                      <MenuItem
                        onClick={() =>
                          openAddProjectToMachine({
                            projectRef: scopeProjectRef(
                              activeProject.environmentId,
                              activeProject.id,
                            ),
                            targetEnvironmentId: id,
                          })
                        }
                      >
                        <span className="truncate">
                          <T>
                            Clone <Var>{activeProject.title}</Var> here…
                          </T>
                        </span>
                      </MenuItem>
                    )}
                    <MenuItem
                      onClick={() =>
                        openCommandPalette({ open: "add-project", addProjectEnvironmentId: id })
                      }
                    >
                      <T>Add project…</T>
                    </MenuItem>
                  </>
                ) : (
                  <p className="px-2 py-1 text-xs text-muted-foreground">
                    {online
                      ? gt`No permission to run tasks.`
                      : gt`Connect this machine to run tasks.`}
                  </p>
                )}
                <MenuSeparator />
                <MenuItem onClick={() => void navigate({ to: "/settings/connections" })}>
                  <T>Manage connections</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          );
        })}
      </div>
      {window.desktopBridge && (
        <Button
          className="ml-auto shrink-0 [-webkit-app-region:no-drag]"
          size="xs"
          variant="ghost-muted"
          onClick={() => {
            setError(null);
            setAdding(true);
          }}
        >
          <PlusIcon className="size-3" /> <T>Add SSH</T>
        </Button>
      )}
      {files && primaryId && (
        <MachineFilesDialog
          local={primaryId}
          remote={files}
          onClose={() => setFiles(null)}
          machines={environments
            .filter(
              (m) =>
                m.connection.phase === "connected" &&
                (m.environmentId === primaryId || m.entry.target._tag === "SshConnectionTarget"),
            )
            .map((m) => ({ id: m.environmentId, label: m.label }))}
        />
      )}
      {renameTarget && (
        <RenameEnvironmentDialog
          open
          onOpenChange={(open) => {
            if (!open) setRenaming(null);
          }}
          target={{
            environmentId: renameTarget.environmentId,
            label: renameTarget.label,
            serverConfig:
              renameTarget.connection.phase === "connected" ? renameTarget.serverConfig : null,
          }}
        />
      )}
      {adding && (
        <AddEnvironmentDialog
          open
          sshShortcut
          routeTarget={null}
          error={error}
          savedEnvironments={environments.filter(
            (e) => e.entry.target._tag !== "PrimaryConnectionTarget",
          )}
          onOpenChange={setAdding}
          onErrorChange={setError}
        />
      )}
    </div>
  );
}
