import type { QuarkIdentity } from "../src/contract/quark-identity.ts";
import type { StampedAgentsRequest } from "../src/quark-host/agents-broker.ts";
import type { NativeSecretRequest } from "../src/quark-host/secret-broker.ts";
import type {
  ConfirmationInput,
  ConfirmationOutcome,
  RequestCaller,
} from "../src/sdk/confirmations.ts";
import type { WebRequest } from "../src/sdk/web.ts";

/** Promise-shaped stand-ins for the native side of the test host’s ports. */
export type NativeSecretHandler = (
  identity: QuarkIdentity,
  request: NativeSecretRequest,
  signal: AbortSignal,
) => Promise<string | null | undefined>;
export type NativeAgentsHandler = (
  identity: QuarkIdentity,
  request: StampedAgentsRequest,
  signal: AbortSignal,
) => Promise<unknown>;
export type NativeWebHandler = (
  identity: QuarkIdentity,
  request: WebRequest,
  signal: AbortSignal,
  person: boolean,
) => Promise<unknown>;
export interface Asked {
  waiting: boolean;
  outcome: Promise<ConfirmationOutcome>;
}
export type ConfirmationHandler = (
  identity: QuarkIdentity,
  input: ConfirmationInput,
  signal: AbortSignal,
  caller?: RequestCaller,
) => Asked;
