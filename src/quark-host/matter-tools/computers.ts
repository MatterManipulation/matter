import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { REMOVE_WITHIN_MS, type Removed, UPDATING_MS } from "../../contract/computers.ts";
import { type ComputerIcon, ComputerIconSchema } from "../../sdk/computer-icons.ts";
import type { CodedEnvelope } from "../../sdk/errors.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { noFields } from "../../sdk/no-fields.ts";
import { codedFailureSchema } from "../../sdk/problems-schema.ts";
import type { PortFailure } from "../ports.ts";
import { answeredMain, askMain, asTask, type MainSilent } from "./main-requests.ts";
import { matterTool } from "./table.ts";

/** The computers this one reaches, as an agent reads them: this computer's
 * name (`here`) and icon, then each added here by name, with its icon once
 * it said one, its address's host and where it stands now in Settings →
 * Connections' words (`state`). `next` is what acts on them, adding being
 * the person's. */
export type ComputersReply =
  | {
      ok: true;
      here: string;
      icon: ComputerIcon;
      /** Where this computer's own update stands, in Settings → General's words. */
      updates: string;
      computers: readonly {
        id: string;
        name: string;
        icon?: ComputerIcon;
        host: string;
        version?: string;
        system?: string;
        state: string;
      }[];
      next: string;
    }
  | CodedEnvelope;
const computersReplySchema: Schema.Codec<ComputersReply> = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    here: Schema.String,
    icon: ComputerIconSchema,
    updates: Schema.String,
    computers: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        icon: Schema.optionalKey(ComputerIconSchema),
        host: Schema.String,
        version: Schema.optionalKey(Schema.String),
        system: Schema.optionalKey(Schema.String),
        state: Schema.String,
      }),
    ),
    next: Schema.String,
  }),
  codedFailureSchema,
]);

/** What became of the Add a computer sheet an agent asked the person to
 * use: the computer added, by its name, or why none was. Nothing of its link. */
export type ComputerAddReply =
  | { ok: true; added: string }
  | { ok: true; added: false; why: string }
  | CodedEnvelope;
const addReplySchema: Schema.Codec<ComputerAddReply> = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), added: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(true), added: Schema.Literal(false), why: Schema.String }),
  codedFailureSchema,
]);

/** This computer's name and icon as they were kept. */
export type ComputerRenameReply = { ok: true; name: string; icon: ComputerIcon } | CodedEnvelope;
const renameReplySchema: Schema.Codec<ComputerRenameReply> = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), name: Schema.String, icon: ComputerIconSchema }),
  codedFailureSchema,
]);

/** The computer the person's card named is no longer reached from here,
 * and what that computer said of its own pairing with this one (`there`):
 * `unpaired` or `already` (it no longer lists this one), `unconfirmed` (no
 * answer in time: it may still), `notAsked` (it was off here, so nothing
 * reached it: it still does). */
export type ComputerRemoveReply =
  | { ok: true; removed: true; there: Removed["there"] }
  | CodedEnvelope;
const removeReplySchema: Schema.Codec<ComputerRemoveReply> = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    removed: Schema.Literal(true),
    there: Schema.Literals(["unpaired", "already", "unconfirmed", "notAsked"]),
  }),
  codedFailureSchema,
]);

/** What a press of a computer's Update became, once the person said yes:
 * it restarts into this one's release (`restarting`); a refusal, or no
 * answer, is a coded failure. */
export type ComputerUpdateReply = { ok: true; restarting: string; next: string } | CodedEnvelope;
const updateReplySchema: Schema.Codec<ComputerUpdateReply> = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), restarting: Schema.String, next: Schema.String }),
  codedFailureSchema,
]);

/** Each computer asked at once, each bounded by its own 10 s for who it is
 * and 10 s for its updates. */
const READ_MS = 25_000;
/** The sheet shown; the person's sheet and the other computer's card not counted. */
const ADD_MS = 10_000;
/** One write of the home. */
const RENAME_MS = 10_000;
/** The whole of Remove once the person says yes: its helpers' stop, the
 * unpair there, then the read and write of the home (`REMOVE_WITHIN_MS`);
 * the person's card not counted. */
const REMOVE_MS = REMOVE_WITHIN_MS;
/** What the other computer says before the card, then its answer, which
 * waits for its own check and download (`UPDATING_MS`); the card not counted. */
const UPDATE_MS = 20_000 + UPDATING_MS;

const renameInput = Schema.Struct({
  name: Schema.optionalKey(
    Schema.String.annotate({
      description: "Its new name.",
    }),
  ),
  // The kinds say what each is: an icon needs no more words.
  icon: Schema.optionalKey(ComputerIconSchema),
});
const removeInput = Schema.Struct({
  name: Schema.String.annotate({
    description: `Its name, from ${MATTER_TOOLS.computers}.`,
  }),
});
const updateInput = removeInput;

/** Matter's tools for Settings → Connections' computers: the ones this one reaches,
 * the person's own Add a computer shown at an agent's ask, this computer's
 * name, and removing one at the person's yes. A pairing link is a secret
 * that never passes through an agent: the person pastes it in the sheet. */
export const computersTools = {
  [MATTER_TOOLS.computers]: matterTool<PortFailure | MainSilent | Schema.SchemaError>()({
    description: `The other computers this Matter reaches, each with whether it answers now, and this one's Matter update; ${MATTER_TOOLS.remoteAccess} says what reaches this one.`,
    input: noFields,
    // A read in every mode: nothing it takes acts, a check of the updates included.
    annotations: { readOnlyHint: true, openWorldHint: false },
    deadlineMs: READ_MS,
    run: (_input, _request, kit) =>
      Effect.map(
        askMain(kit, READ_MS, computersReplySchema, (main) => main.computers),
        answeredMain,
      ),
  }),
  // It waits for the person, so it answers with a task once it does. No
  // card before the sheet: the other computer's card is the gate.
  [MATTER_TOOLS.computerAdd]: matterTool<never>()({
    description:
      "Show the person Add a computer: they add one on their Tailscale network, or paste its link, and you see neither. Answers with a task: the computer added, or why none was.",
    input: noFields,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
    deadlineMs: ADD_MS,
    run: (_input, request, kit) =>
      asTask(MATTER_TOOLS.computerAdd, ADD_MS, addReplySchema)(request, kit, (main, context) =>
        main.computerAdd(context),
      ),
  }),
  [MATTER_TOOLS.computerRename]: matterTool<PortFailure | MainSilent | Schema.SchemaError>()({
    description: "Rename this computer or change its icon.",
    input: renameInput,
    // No card: the person's own Rename asks nothing either.
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: RENAME_MS,
    run: (change, _request, kit) =>
      Effect.map(
        askMain(kit, RENAME_MS, renameReplySchema, (main) => main.computerRename(change)),
        answeredMain,
      ),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.computerRemove]: matterTool<never>()({
    description:
      "Remove a computer once the person confirms: its windows close, and adding it again needs approval there. Answers with a task, then whether it still lists this one.",
    input: removeInput,
    // Checked: `src/server/agent-computers.ts` removes only after
    // `personDecides` returns no refusal, and only the ID its card named.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: REMOVE_MS,
    run: ({ name }, request, kit) =>
      asTask(MATTER_TOOLS.computerRemove, REMOVE_MS, removeReplySchema)(
        request,
        kit,
        (main, context) => main.computerRemove(name, context),
      ),
  }),
  // It waits for the person, so it answers with a task once it does.
  [MATTER_TOOLS.computerUpdate]: matterTool<never>()({
    description: `Update Matter on a computer on an older release than this one, once the person confirms: it restarts, and what its agents run stops. ${MATTER_TOOLS.computers} says which can.`,
    input: updateInput,
    // Checked: `src/server/agent-computers.ts` asks only after
    // `personDecides` returns no refusal, and only the releases its card named.
    asksThePerson: true,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    deadlineMs: UPDATE_MS,
    run: ({ name }, request, kit) =>
      asTask(MATTER_TOOLS.computerUpdate, UPDATE_MS, updateReplySchema)(
        request,
        kit,
        (main, context) => main.computerUpdate(name, context),
      ),
  }),
};
