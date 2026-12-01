import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import type { DependencyConnection, DependencyRefusal } from "../sdk/dependency-unavailable.ts";
import { WIRE_TEXT_MAX } from "../sdk/errors.ts";

/** How Matter starts quark processes: the Node to run (Electron as Node in
 * Matter), the built `quark-process.mjs`, and their environment. */
export interface QuarkProcessLaunch {
  node: string;
  entry: string;
  env?: NodeJS.ProcessEnv;
  /** A folder whose packages supply quarks' native externals; absent: Matter's own. */
  resolveFrom?: string;
  /** How often a quark process beats, and how long a silence ends it. */
  heartbeatMs?: number;
  silentMs?: number;
}

/** A call this quark makes to one of its providers, as it asked. */
export interface UseRequest {
  provider: string;
  service: string;
  member: string;
  input?: unknown;
  /** Its own call it was made within, when it was made in one. */
  during?: string;
}

/** What main says of a contract route a consumer's code names but its
 * manifest doesn't declare: its process is the quark's code, so a bug. */
export const undeclaredInterface = (provider: string, service: string) =>
  new Error(`Undeclared dependency interface: ${provider} ${service}`);

/** A reference a quark asks Matter for: `id` of `kind` of `provider`, which
 * it reaches by the route `service` of a contract version it uses, or which
 * the agent behind its call `call` named, with no contract. */
export type GluonRefRequest = { provider: string; kind: string; id: string } & (
  | { service: string; call?: never }
  | { call: string; service?: never }
);

/** At most this many calls run in one quark at once, counted until each has
 * finished in the quark, even after its caller stopped waiting; more are
 * refused with `quarkBusy`. */
export const QUARK_CALLS_IN_FLIGHT = 64;

class QuarkBusy extends matterFailure<QuarkBusy>()("QUARK_BUSY", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} has too many calls running`,
  guidance: "Wait for its calls to finish, then try again.",
}) {}
export const quarkBusy = (title: string) => new QuarkBusy({ title });

/** What a consumer's process knows of a provider it declared, as Matter last
 * said, which it says again whenever any of it changes: whether it is
 * connected (its client's `availability`), its title while it is installed, which the
 * consumer's calls through it name it by to the person, and, when it runs and
 * doesn't offer what the quark was built for, why Matter won't bind it for
 * this run, which those calls answer. */
export interface ProviderState {
  connection: DependencyConnection;
  title?: string;
  refused?: DependencyRefusal;
}

const wireText = Schema.String.check(Schema.isMaxCodePoints(WIRE_TEXT_MAX));

/** What a quark process may send Matter on the event lane. Its code is the
 * quark's, so Matter checks every message, once, here; one that doesn't
 * parse is dropped. */
export const quarkMessageSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("heartbeat") }),
  Schema.Struct({
    type: Schema.Literal("crashed"),
    error: wireText,
    stack: Schema.optionalKey(wireText),
  }),
]);

/** The refusal of a quark's `open` that no call it answers asked for: from
 * start or `Poller.every`, or once its call has ended. */
class OpenOutsideCall extends matterFailure<OpenOutsideCall>()("OPEN_OUTSIDE_CALL", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} opens its window only while answering a call.`,
  guidance: "Ask your agent to fix how the quark opens its window.",
  agentGuidance: `Open it from a method its window, an agent's tool or another quark calls, never from start or Poller.every.`,
}) {}
export const openOutsideCall = (title: string) => new OpenOutsideCall({ title });
