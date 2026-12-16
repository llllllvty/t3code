import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

// Desktop owns the forwarding process. Only its live port is shared with the
// local server, never the SSH login or the client's pairing credentials.
export const SshRoute = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.Int,
    port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  }),
);
export const sshRouteFile = (id: EnvironmentId) => `ssh-route-${encodeURIComponent(id)}.json`;
