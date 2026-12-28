// The words of Matter's card asking to turn an undecided allowed action on
// for an agent's direct call (`Router.into`), from what the host holds alone:
// the installed manifest, who called as main stamped it, and the quark's own
// line for the call. What the switch covers is read from the manifest, never
// from anything the quark says as it is called.

import { type AgentEngine, agentEngineName } from "../sdk/agents.ts";
import { declaredMethod } from "../sdk/build/manifest.ts";
import type { ConfirmationInput, PermissionCard, RequestCaller } from "../sdk/confirmations.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import type { JsonValue } from "../sdk/json.ts";
import { ASKS_THE_PERSON } from "../sdk/matter-names.ts";
import { shownInput } from "./shown-input.ts";

type Operation = QuarkManifest["operations"][number];

/** Whether a tool asks the person itself before it acts. */
const asksFirst = (operation: Pick<Operation, "_meta">): boolean =>
  operation._meta?.[ASKS_THE_PERSON] === true;

/** The allowed action a tool asks under, as the gate reads it: its own, or
 * that of the method it serves. */
const permissionOf = (
  manifest: QuarkManifest,
  operation: Pick<Operation, "permission" | "service" | "member">,
): string | undefined =>
  operation.permission ?? declaredMethod(manifest, operation.service, operation.member)?.permission;

/** Every tool `permission` covers in the installed package, by title, in
 * the order the manifest lists them. */
const coveredTools = (manifest: QuarkManifest, permission: string) =>
  manifest.operations
    .filter((operation) => permissionOf(manifest, operation) === permission)
    .map((operation) => ({ title: operation.title, asks: asksFirst(operation) }));

/** Who asks, as the card says it once, where it shows apart from the
 * conversation that asked: the engine and conversation of an agent of
 * Matter's, the computer an agent of another one is on, by the name Remote
 * access gave its device, or an outside client by its own label, which is
 * only a label. */
export function askedBy(caller: RequestCaller | undefined, engine?: AgentEngine): string {
  const named = engine === undefined ? undefined : agentEngineName(engine);
  switch (caller?.kind) {
    case "matter-agent":
      return `${named ?? "Matter's agent"}, in “Matter's agent”`;
    case "quark-agent":
      return `${named ?? `${caller.quark}'s agent`}, in “${caller.name}”`;
    case "computer":
      return `An agent on ${caller.name}`;
    case "outside":
      return caller.name === undefined
        ? "An agent outside Matter"
        : `${caller.name}, outside Matter`;
    default:
      return "An agent";
  }
}

/** Matter's card for a call of `operation` under the undecided `permission`:
 * what the person reads of it, and what the host stamps on it: who asks,
 * the call as its tool's title and its input as Matter shows it (no quark
 * code has run for it), and what the switch covers. */
export function permissionCard(
  manifest: QuarkManifest,
  operation: Operation,
  permission: string,
  asker: string,
  input: JsonValue | undefined,
): { readonly input: ConfirmationInput; readonly card: PermissionCard } {
  const action = manifest.permissions?.find((each) => each.id === permission)?.title ?? permission;
  const asks = asksFirst(operation);
  return {
    input: {
      title: `Turn on “${action}” for ${manifest.title}?`,
      rows: [],
      confirmLabel: asks ? "Turn on" : "Turn on and do this",
      declineLabel: "Keep off",
      deliberate: true,
    },
    card: {
      quark: manifest.title,
      action,
      asks,
      askedBy: asker,
      call: { title: operation.title, fields: shownInput(input, operation.inputSchema) },
      covers: coveredTools(manifest, permission),
    },
  };
}

/** `value`, frozen to its leaves, as the card's bound call carries it. */
export function deepFrozen<A>(value: A): A {
  if (typeof value === "object" && value !== null) {
    for (const each of Object.values(value)) deepFrozen(each);
    Object.freeze(value);
  }
  return value;
}
