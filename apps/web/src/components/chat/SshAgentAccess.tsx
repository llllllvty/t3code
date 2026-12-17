import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { AuthAccessWriteScope, AuthMcpClientAccess, type EnvironmentId } from "@t3tools/contracts";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { readLocalApi } from "~/localApi";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { requestConfirmDialog } from "~/confirmDialog";
import { accessConfig } from "../auth/ConnectAgentSurface";
import { MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { cn } from "../../lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironment, useEnvironmentHttpBaseUrl } from "../../state/environments";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { mintPairingCodeOn } from "../../state/peerPairingCode";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function MachineTrigger({
  source,
  target,
  online,
  selected,
  rename,
  browse,
  children,
}: {
  source: EnvironmentId | null;
  target: EnvironmentId;
  online: boolean;
  selected: boolean;
  rename: () => void;
  browse: () => void;
  children: React.ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const primary = useEnvironment(source);
  const remote = useEnvironment(target);
  const base = useEnvironmentHttpBaseUrl(target);
  const url = base ? new URL(base).origin : null;
  const writable = useEnvironmentScope(source, AuthAccessWriteScope);
  const canPair = useEnvironmentScope(target, AuthAccessWriteScope);
  const enabled =
    source !== null &&
    online &&
    writable &&
    primary?.connection.phase === "connected" &&
    offersLinkedEnvironments(primary.serverConfig);
  const links = useEnvironmentQuery(
    enabled ? peerLinkEnvironment.list({ environmentId: source, input: {} }) : null,
  );
  const existing = links.data?.links.find((link) => link.environmentId === target);
  // Forgetting a link in Connections is an explicit opt-out. Reconnecting
  // the same machine must not silently grant access again.
  const [seen, setSeen] = useLocalStorage(
    `ssh-agent-link:${source}:${target}`,
    false,
    Schema.Boolean,
  );
  const [failed, setFailed] = useState(false);
  const attempted = useRef<string | null>(null);
  const link = useAtomCommand(peerLinkEnvironment.link, {
    reportFailure: false,
    reportDefect: false,
  });
  const [busy, setBusy] = useState(false);
  const provision = async (
    origin: string,
    access: AuthMcpClientAccess,
    previous?: AuthMcpClientAccess,
  ) => {
    if (!source) return;
    setBusy(true);
    try {
      const code = await mintPairingCodeOn(target, access);
      const result = Result.isFailure(code)
        ? null
        : await link({
            environmentId: source,
            input: {
              url: origin,
              sshTunnel: true,
              expectedEnvironmentId: target,
              pairingCode: code.success,
              access,
              ...(previous ? { sshPreviousAccess: previous } : {}),
            },
          });
      if (result?._tag !== "Success" || (previous && result.value.access !== access)) {
        setFailed(true);
        if (previous) {
          links.refresh();
          toastManager.add({
            type: "error",
            title: gt`Could not change access. Check the connection and try again.`,
          });
        }
        return;
      }
      setSeen(true);
      setFailed(false);
      if (previous) {
        const name = result.value.label;
        const level = m(accessConfig[result.value.access].label);
        if (result.value.previousSessionUnconfirmed) {
          toastManager.add({
            type: "warning",
            title: gt`Access changed to ${{ level }}`,
            description: gt`Check Sharing & access on ${{ name }}. The previous session may still be authorized.`,
          });
        } else toastManager.add({ type: "success", title: gt`${{ name }} · ${{ level }}` });
      }
    } finally {
      setBusy(false);
    }
  };
  const autoLink = useEffectEvent((origin: string) => provision(origin, "approval-required"));
  const ready =
    enabled &&
    canPair &&
    links.isSuccess &&
    !links.isPending &&
    !links.error &&
    remote?.connection.phase === "connected" &&
    remote.serverConfig?.environment.capabilities.peerLinks === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- provision once when the SSH session and local permissions are both available
  useEffect(() => {
    if (seen) return;
    if (existing) {
      setSeen(true);
      return;
    }
    if (!ready || !url || attempted.current === url) return;
    attempted.current = url;
    void autoLink(url);
  }, [existing, ready, seen, setSeen, url]);
  const canChange = ready && url && existing?.sshTunnel && !busy;
  const openMenu = async (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const api = readLocalApi();
    if (!api) return;
    const current = existing?.access;
    const levels = AuthMcpClientAccess.literals;
    const action = await api.contextMenu.show(
      [
        ...(source ? [{ id: "browse", label: gt`Browse Files`, disabled: !online }] : []),
        { id: "rename", label: gt`Rename` },
        ...(source
          ? [
              {
                id: "access",
                label: gt`Access level`,
                disabled: !canChange,
                children: levels.map((level) => ({
                  id: level,
                  label: m(accessConfig[level].label),
                  checked: current === level,
                })),
              },
            ]
          : []),
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (action === "browse") return browse();
    if (action === "rename") return rename();
    const next = levels.find((level) => level === action);
    if (
      !next ||
      !canChange ||
      !current ||
      !url ||
      (next === current && existing?.status !== "expired")
    )
      return;
    const name = remote?.label ?? target;
    const level = m(accessConfig[next].label);
    const description = m(accessConfig[next].description);
    if (
      await requestConfirmDialog(
        gt`Change access to ${{ level }} on ${{ name }} for all local conversations? ${{ description }}`,
      )
    ) {
      await provision(url, next, current);
    }
  };
  let status = null;
  if (source && online && (busy || !existing || existing.status === "expired")) {
    if (busy) status = <T>Linking…</T>;
    else if (failed || links.error || existing?.status === "expired") {
      status = (
        <span className="text-warning-foreground">
          <T>Link failed</T>
        </span>
      );
    } else if (seen || !enabled || !canPair) {
      status = (
        <span className="text-muted-foreground">
          <T>Not linked</T>
        </span>
      );
    } else status = <T>Linking…</T>;
  }
  return (
    <MenuTrigger
      render={
        <button
          type="button"
          aria-current={selected ? "true" : undefined}
          onContextMenu={(event) => void openMenu(event)}
          className={cn(
            "flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 whitespace-nowrap hover:bg-muted",
            selected && "border-foreground/25 bg-accent font-medium",
          )}
        />
      }
    >
      {children}
      {status}
    </MenuTrigger>
  );
}
