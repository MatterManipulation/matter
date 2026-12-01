// Matter's endpoint as a test of the agent stands it in: an address, and the
// tokens it issues and revokes, as the test plays them.
import * as Effect from "effect/Effect";
import type { QuarkAgentCaller } from "../src/quark-host/callers.ts";
import { EndpointAccess, type EndpointAddress } from "../src/quark-host/endpoint-access.ts";

export const endpointAccessOf = ({
  address = Effect.succeed({ url: "http://127.0.0.1:1/mcp", token: "a", agentToken: "a" }),
  issue = () => "token",
  revoke = () => {},
}: {
  readonly address?: Effect.Effect<EndpointAddress>;
  readonly issue?: (agent: QuarkAgentCaller) => string;
  readonly revoke?: (installation: string) => void | Promise<void>;
} = {}) =>
  EndpointAccess.of({
    address,
    issue: (agent) => Effect.sync(() => issue(agent)),
    issueHelper: () => Effect.die(new Error("No helpers in this test")),
    revoke: (installation) => Effect.promise(async () => revoke(installation)),
    bearerOf: () => Effect.succeed(undefined),
    attach: () => Effect.void,
    startSession: () => Effect.die(new Error("No outside sessions in this test")),
    sessionOf: () => Effect.succeed(undefined),
    endSession: () => Effect.succeed(undefined),
  });
