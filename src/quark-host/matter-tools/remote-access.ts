import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ReachStep } from "../../sdk/devices.ts";
import type { CodedEnvelope } from "../../sdk/errors.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { noFields } from "../../sdk/no-fields.ts";
import { codedFailureSchema } from "../../sdk/problems-schema.ts";
import type { PortFailure } from "../ports.ts";
import { answeredMain, askMain, asTask, type MainSilent } from "./main-requests.ts";
import { matterTool } from "./table.ts";

/** Whether the person's devices can reach Matter, as an agent reads it:
 * `kind` names the state (`on`, `off`, `refused`, `step`, `funnel`, `taken`,
 * `unknown`) beside its words: the step left, with the page's own sentence
 * for it (`says`); Funnel on for Matter's address, which is neither on nor
 * off; off, with `says` when Tailscale refused or Serve is taken/unreadable;
 * or on, at its address. `next` is what acts on it. */
export type RemoteAccessReach =
  | { ok: true; kind: "step"; step: ReachStep; says: string; next: string }
  | { ok: true; kind: "funnel"; funnel: true; says: string; next: string }
  | {
      ok: true;
      kind: "off" | "refused" | "taken" | "unknown";
      on: false;
      says?: string;
      next: string;
    }
  | { ok: true; kind: "on"; on: true; address: string; next: string };
export type RemoteAccessReply = RemoteAccessReach | CodedEnvelope;
const reachFields = [
  {
    ok: Schema.Literal(true),
    kind: Schema.Literal("step"),
    step: Schema.Literals(["install", "signIn", "https", "restart"]),
    says: Schema.String,
    next: Schema.String,
  },
  {
    ok: Schema.Literal(true),
    kind: Schema.Literal("funnel"),
    funnel: Schema.Literal(true),
    says: Schema.String,
    next: Schema.String,
  },
  {
    ok: Schema.Literal(true),
    kind: Schema.Literals(["off", "refused", "taken", "unknown"]),
    on: Schema.Literal(false),
    says: Schema.optionalKey(Schema.String),
    next: Schema.String,
  },
  {
    ok: Schema.Literal(true),
    kind: Schema.Literal("on"),
    on: Schema.Literal(true),
    address: Schema.String,
    next: Schema.String,
  },
] as const;
const remoteAccessReplySchema: Schema.Codec<RemoteAccessReply> = Schema.Union([
  ...reachFields.map((fields) => Schema.Struct(fields)),
  codedFailureSchema,
]);

/** A paired device as an agent reads it: its name, the computer's day it
 * last opened Matter or paired (`2026-11-17`), and whether a page of it is
 * open now. Nothing of its ID or token. */
export interface ListedDevice {
  readonly name: string;
  readonly lastUsed: string;
  readonly connected?: true;
}
/** The devices paired, or why they can't be read. */
export type PairedList = readonly ListedDevice[] | { readonly unreadable: string };
/** The reach, with the devices paired. */
export type RemoteAccessRead = (RemoteAccessReach & { devices: PairedList }) | CodedEnvelope;
const pairedList = Schema.Union([
  Schema.Array(
    Schema.Struct({
      name: Schema.String,
      lastUsed: Schema.String,
      connected: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  Schema.Struct({ unreadable: Schema.String }),
]);
const remoteAccessReadSchema: Schema.Codec<RemoteAccessRead> = Schema.Union([
  ...reachFields.map((fields) => Schema.Struct({ ...fields, devices: pairedList })),
  codedFailureSchema,
]);

/** What became of the link an agent asked the person to pair with: the
 * device they let in, by its name, or why none got in. Nothing of the link. */
export type PairAskReply =
  | { ok: true; paired: string }
  | { ok: true; paired: false; why: string }
  | CodedEnvelope;
const pairAskReplySchema: Schema.Codec<PairAskReply> = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), paired: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(true), paired: Schema.Literal(false), why: Schema.String }),
  codedFailureSchema,
]);

/** Two reads of Tailscale at once, each bounded by its own 5 s. */
const READ_MS = 15_000;
/** A read, the turn's 10 s and a read again; the person's card not counted. */
const SET_MS = 30_000;
/** A read, then a link's two; the person's sheet and card not counted. */
const PAIR_MS = 30_000;

const setInput = Schema.Struct({
  on: Schema.Boolean.annotate({
    description: "true opens Matter to the person's devices; false closes it to them.",
  }),
});

/** Matter's tools that read whether the person's devices can reach Matter
 * through Tailscale, turn Serve's forward at their yes, and show them a code
 * to pair a device with. None runs a command of a step, the agent does with
 * its own tools, and none gives the agent anything of a link. */
export const remoteAccessTools = {
  [MATTER_TOOLS.remoteAccess]: matterTool<PortFailure | MainSilent | Schema.SchemaError>()({
    description:
      "Whether the person's phone or another computer can open Matter through Tailscale (a step left, off, on, or Funnel exposing it), and the devices paired; it says what acts next. Never suggest Funnel, a tunnel or a public address.",
    input: noFields,
    annotations: { readOnlyHint: true, openWorldHint: false },
    deadlineMs: READ_MS,
    run: (_input, _request, kit) =>
      Effect.map(
        askMain(kit, READ_MS, remoteAccessReadSchema, (main) => main.remoteAccess),
        answeredMain,
      ),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.remoteAccessSet]: matterTool<never>()({
    description:
      "Open Matter to the person's devices through Tailscale, or close it, which lets out every device in through it (they stay paired), once they confirm. Answers with a task while they decide.",
    input: setInput,
    // Checked: `src/server/agent-remote-access.ts` turns Serve only after
    // `personDecides` returns no refusal; a step left or a forward already
    // as asked asks nobody and turns nothing.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: SET_MS,
    run: ({ on }, request, kit) =>
      asTask(MATTER_TOOLS.remoteAccessSet, SET_MS, remoteAccessReplySchema)(
        request,
        kit,
        (main, context) => main.remoteAccessSet(on, context),
      ),
  }),
  // It waits for the person, so it answers with a task once it does. No
  // card before the sheet: the card that names the device is the gate.
  [MATTER_TOOLS.remoteAccessPair]: matterTool<never>()({
    description:
      "Show the person a code in Matter's window to pair their phone, which gets in only at their yes on Matter's card; a computer is added from the other one instead. Answers with a task: the device's name, or why none paired.",
    input: noFields,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    deadlineMs: PAIR_MS,
    run: (_input, request, kit) =>
      asTask(MATTER_TOOLS.remoteAccessPair, PAIR_MS, pairAskReplySchema)(
        request,
        kit,
        (main, context) => main.remoteAccessPair(context),
      ),
  }),
};
