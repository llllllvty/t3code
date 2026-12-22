import { DESKTOP_RELEASE_REPOSITORY } from "@t3tools/shared/cliRelease";
import type { ManagedUpdatesMode } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export interface UpdatePolicy {
  readonly github?: typeof DESKTOP_RELEASE_REPOSITORY;
  readonly mode: ManagedUpdatesMode;
  readonly feedUrl: string | undefined;
  readonly allowNightly: boolean;
  /** Why the updater is restricted, shown in place of update actions; `null` when unmanaged. */
  readonly message: string | null;
}

export class DesktopUpdatePolicy extends Context.Service<DesktopUpdatePolicy, UpdatePolicy>()(
  "@t3tools/desktop/updates/DesktopUpdatePolicy",
) {}

export const unmanagedUpdatePolicy: UpdatePolicy = {
  mode: "auto",
  feedUrl: undefined,
  allowNightly: true,
  message: null,
};

export const layer = Layer.succeed(DesktopUpdatePolicy, {
  ...unmanagedUpdatePolicy,
  github: DESKTOP_RELEASE_REPOSITORY,
  allowNightly: false,
});

export const layerTest = (policy: UpdatePolicy = unmanagedUpdatePolicy) =>
  Layer.succeed(DesktopUpdatePolicy, policy);
