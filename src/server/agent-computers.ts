import { randomUUID } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ReachedComputer } from "../contract/computers.ts";
import {
  removeAsk,
  type Standing,
  standingLine,
  standingWords,
  updateAsk,
} from "../contract/computers.ts";
import { updateSentences } from "../contract/update-words.ts";
import type { Connection } from "../door/connection.ts";
import type { ComputerChange, ThisComputer } from "../home/computer.ts";
import type {
  ComputerAddReply,
  ComputerRemoveReply,
  ComputerRenameReply,
  ComputersReply,
  ComputerUpdateReply,
} from "../quark-host/matter-tools/computers.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { MATTER_REQUESTER } from "../sdk/confirmations.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { Updates } from "../updates/updates.ts";
import { type AskContext, NoMatterWindow, personDecides } from "./agent-asks.ts";
import {
  type AddEnd,
  type AddFailure,
  ComputerOff,
  ComputerOutdated,
  type Computers,
} from "./computers.ts";

/** Where agents may work: another computer only as the person asks. */
const ELSEWHERE = `A tool that takes on works on one of them: give it only when the person named that computer.`;

/** What adds one: the person, in a sheet an agent can open for them. */
const ADDING = `${MATTER_TOOLS.computerAdd} shows the person their computers on their Tailscale network to add, or where to paste a pairing link`;

/** No Matter window to show Add a computer in. */
const noWindowToAdd = () =>
  new NoMatterWindow({
    nowhere: "add a computer",
    instead: "The person adds it in Settings → Connections themselves",
  });

/** The last refusal the sheet showed, as the agent reads it: one fixed
 * sentence per code, with no name, host or address in it. The sheet keeps
 * its own words for the person. */
const REFUSED: Readonly<Record<AddFailure["_tag"], string>> = {
  COMPUTER_LINK_UNREADABLE: "What the person pasted isn't a pairing link.",
  COMPUTER_LINK_REFUSED: "The other computer refused the link, or the link had ended.",
  COMPUTER_KNOCK_REFUSED: "The other computer didn't let this one in.",
  COMPUTER_KNOCK_UNANSWERED: "Nobody answered on the other computer in two minutes.",
  COMPUTER_KNOCK_BUSY: "The other computer was answering another computer.",
  COMPUTER_KNOCK_WAITS:
    "The other computer takes another ask from this one only a minute after the last that it didn't let in.",
  COMPUTER_NOT_THE_SAME:
    "Another computer answered at that computer's address, so nothing was added.",
  COMPUTER_IS_THIS_ONE: "The link was this computer's own.",
  COMPUTER_ALREADY_ADDED: "That computer is already added.",
  COMPUTER_LINK_OF_ANOTHER: "The link was of another computer than the one being paired again.",
  COMPUTER_NOT_ADDED: "The computer being paired again was removed meanwhile.",
  COMPUTER_UNREACHABLE: "The other computer didn't answer.",
  COMPUTER_LINK_OUTSIDE:
    "The link was of a computer outside the person's Tailscale network, which Matter never adds.",
  COMPUTER_OUTSIDE_NETWORK:
    "The other computer's address is outside the person's Tailscale network.",
  COMPUTER_ANSWERED_WRONG: "The other computer didn't answer as Matter does.",
  COMPUTERS_UNREADABLE: "Matter can't read its list of computers.",
  HOME_RECORD_INVALID: "Matter couldn't save the computer.",
  HOME_FILE_WRITE_FAILED: "Matter couldn't save the computer.",
};

/** Why no computer was added for an agent's ask: the last refusal its
 * sheet showed, or how it ended. */
const notAdded = (end: Exclude<AddEnd, { added: string } | { ended: "away" }>): string => {
  switch (end.ended) {
    case "replaced":
      return "Another ask to add a computer took its place.";
    case "busy":
      return "The person is adding a computer already.";
    case "closed":
      return end.failed ? REFUSED[end.failed] : "The person closed it without adding a computer.";
    case "gone":
      return end.failed
        ? REFUSED[end.failed]
        : "Matter's window closed before a computer was added.";
  }
};

/** No computer added here goes by the name the agent gave. */
class ComputerNotNamed extends matterFailure<ComputerNotNamed>()("COMPUTER_NOT_NAMED", {
  fields: { computer: Schema.String },
  unsent: ["computer"],
  message: ({ computer }) => `No computer added here is named ${computer}.`,
  agentGuidance: `${MATTER_TOOLS.computers} lists them by name.`,
}) {}

/** More than one computer added here goes by that name: a name can't say which. */
class ComputerNamedTwice extends matterFailure<ComputerNamedTwice>()("COMPUTER_NAMED_TWICE", {
  fields: { computer: Schema.String },
  unsent: ["computer"],
  message: ({ computer }) => `More than one computer added here is named ${computer}.`,
  agentGuidance: `${MATTER_TOOLS.computers} lists each with its ID, which on takes; the person removes one they don't mean in Settings → Connections.`,
}) {}

/** A rename that gave neither a name nor an icon. */
class ComputerUnchanged extends matterFailure<ComputerUnchanged>()("COMPUTER_UNCHANGED", {
  message: "Nothing was given to change: a name, an icon or both.",
}) {}

/** Where an agent's `on` points: this computer, or one added here. */
type OnComputer = { readonly here: true } | { readonly computer: ReachedComputer };

/** The computer the person's card named was removed meanwhile. */
class ComputersChanged extends matterFailure<ComputersChanged>()("COMPUTERS_CHANGED", {
  message: "The computers changed while the person decided, so nothing was removed.",
  agentGuidance: `Read them again with ${MATTER_TOOLS.computers}, then ask again.`,
}) {}

/** The computer's Matter, or the computer, changed while the person decided. */
class ComputerUpdateChanged extends matterFailure<ComputerUpdateChanged>()(
  "COMPUTER_UPDATE_CHANGED",
  {
    fields: { computer: Schema.String },
    unsent: ["computer"],
    message: ({ computer }) =>
      `${computer} changed while the person decided, so nothing was updated.`,
    agentGuidance: `Read it again with ${MATTER_TOOLS.computers}, then ask again.`,
  },
) {}

/** A press can't update that computer from here: its row's words say why,
 * and what the person does instead. */
class ComputerNotUpdatable extends matterFailure<ComputerNotUpdatable>()("COMPUTER_NOT_UPDATABLE", {
  fields: { state: Schema.String },
  unsent: ["state"],
  message: ({ state }) => state,
}) {}

/** That computer didn't restart: its row's words say why. */
class ComputerUpdateRefused extends matterFailure<ComputerUpdateRefused>()(
  "COMPUTER_UPDATE_REFUSED",
  {
    fields: { state: Schema.String },
    unsent: ["state"],
    message: ({ state }) => state,
  },
) {}

/** No answer came by the press's bound: whether it restarts is unknown. */
class ComputerUpdateUnanswered extends matterFailure<ComputerUpdateUnanswered>()(
  "COMPUTER_UPDATE_UNANSWERED",
  {
    fields: { computer: Schema.String },
    unsent: ["computer"],
    message: ({ computer }) => `${computer} didn't answer, so whether it is updating isn't known.`,
    agentGuidance: `${MATTER_TOOLS.computers} shows where it stands.`,
  },
) {}

/** A computer's standing in one or two sentences, with its name: its row's words. */
const sentences = (standing: Standing, name: string) => {
  const { said, check } = standingWords(standing, name, "link");
  return check ? `${said} ${check}` : said;
};

/**
 * An agent's `matter_computers`, `matter_computer_rename` and
 * `matter_computer_add` and `matter_computer_remove`, over the `computers`
 * this one reaches and this computer (`self`): what Settings → Connections
 * shows and does, adding in its own sheet in Matter's `window`.
 * The read asks each computer who it is, once, all at once. A rename asks
 * nobody, as the person's own doesn't; a removal asks the person first,
 * with the page's own words, and removes only the computer its card named.
 */
export const agentComputers = (
  computers: Computers["Service"],
  self: ThisComputer["Service"],
  /** Matter's window's connection, while one is live. */
  window: () => Connection["Service"] | undefined,
) => ({
  /** The read, with where this computer's own update stands in Settings →
   * General's words: a read in every mode, which checks nothing. */
  read: Effect.gen(function* () {
    const updates = yield* Updates;
    const [{ name: here, icon }, standings, view] = yield* Effect.all([
      self.now,
      computers.standings,
      updates.view,
    ]);
    return {
      ok: true,
      here,
      icon,
      updates: updateSentences(view),
      computers: standings.map(({ computer, standing, runs }) => ({
        id: computer.id,
        name: computer.name,
        ...(computer.icon ? { icon: computer.icon } : {}),
        host: new URL(computer.origin).hostname,
        ...(runs?.version !== undefined ? { version: runs.version } : {}),
        ...(runs?.platform !== undefined ? { system: runs.platform } : {}),
        state: standingLine(standing, computer.name, "link"),
      })),
      next:
        standings.length === 0
          ? `No other computer is added. ${ADDING}; ${MATTER_TOOLS.computerRename} renames this one or changes its icon.`
          : `${ADDING}; ${MATTER_TOOLS.computerRename} renames this one or changes its icon; ${MATTER_TOOLS.computerRemove} removes one and ${MATTER_TOOLS.computerUpdate} updates one on an older release, once the person confirms. ${ELSEWHERE}`,
    } satisfies ComputersReply;
  }),
  /**
   * The computer an agent's `on` names, exactly as chosen: this one when it
   * is left out or names this one, else the computer added here with that
   * ID, else the one by that name. The one whose name here it is is asked
   * whether it still goes by it, and no other, and fails as it does where it
   * doesn't say; where it says another, or none
   * goes by it here, each is asked who it is (`standings`) and their names
   * now decide, so a name one has left never reaches it. A name two share,
   * this one's included, names neither; one off here is asked nothing.
   */
  on: Effect.fn("AgentComputers.on")(function* (on: string | undefined) {
    if (on === undefined) return { here: true } satisfies OnComputer;
    if (on === (yield* self.now).id) return { here: true } satisfies OnComputer;
    const listed = yield* computers.listed;
    const pick = (all: readonly ReachedComputer[], here: string) =>
      Effect.gen(function* () {
        const named = all.filter((each) => each.name === on);
        if (named.length + (here === on ? 1 : 0) > 1)
          return yield* new ComputerNamedTwice({ computer: on });
        return here === on ? ("here" as const) : named[0];
      });
    let one =
      listed.find((each) => each.id === on) ?? (yield* pick(listed, (yield* self.now).name));
    // One that doesn't answer fails here: nothing goes by a name nobody confirmed.
    if (
      one === undefined ||
      (one !== "here" && one.id !== on && (yield* computers.leftName(one.id, on)))
    )
      one = yield* pick(
        (yield* computers.standings).flatMap(({ computer, standing: { kind } }) =>
          kind === "connected" || kind === "outdated" || kind === "off" ? [computer] : [],
        ),
        (yield* self.now).name,
      );
    if (!one) return yield* new ComputerNotNamed({ computer: on });
    if (one === "here") return { here: true } satisfies OnComputer;
    if (one.off) return yield* new ComputerOff({ computer: one.name });
    // On another Matter, as it last said: nothing there would take it.
    if (yield* computers.outdated(one.id))
      return yield* new ComputerOutdated({ computer: one.name });
    return { computer: one } satisfies OnComputer;
  }),
  /**
   * An agent's `matter_computer_add`: Settings → Connections' own Add a
   * computer, shown in Matter's window, where the person pastes the other
   * computer's link and compares its code. It answers what became of that
   * sheet alone, once, and never anything of its link, code or session. The
   * other computer's card is the gate; this asks nothing before the sheet.
   * A call cancelled tells the window, and the sheet closes while nothing
   * is typed in it; one typed in stays the person's, and what it adds is
   * heard by nobody.
   */
  add: Effect.fn("AgentComputers.add")(function* (context: AskContext) {
    const shows = window();
    if (!shows) return yield* noWindowToAdd();
    const ask = {
      id: randomUUID(),
      shown: yield* Deferred.make<void>(),
      ends: yield* Deferred.make<AddEnd>(),
    };
    let asking = false;
    const end = yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* computers.askAdd(shows, ask);
        // The window went between: its ask goes unheard.
        if (!shows.push("matter.computers.onAddAsked", { ask: ask.id })) {
          yield* computers.retireAsk(ask.id);
          return yield* noWindowToAdd();
        }
        return yield* restore(
          Effect.gen(function* () {
            // Until the page shows the sheet, its time is Matter's own, bounded.
            const before = yield* Effect.raceFirst(
              Effect.as(Deferred.await(ask.shown), undefined),
              Deferred.await(ask.ends),
            );
            if (before) return before;
            // The person has the sheet, then the other computer's card.
            asking = true;
            context.turns?.("asking");
            return yield* Deferred.await(ask.ends);
          }),
        ).pipe(
          // However its call ends, cancelled included, its ask is retired, so
          // no sheet's add settles it, and a sheet still showing for it hears so.
          Effect.ensuring(
            Effect.andThen(
              computers.retireAsk(ask.id),
              Effect.sync(() => void shows.push("matter.computers.onAddAsked", { ended: ask.id })),
            ),
          ),
        );
      }),
    );
    // The first-open screens hold the window: as if there were none.
    if ("ended" in end && end.ended === "away") return yield* noWindowToAdd();
    if (asking) context.turns?.("added" in end ? "confirmed" : "cancelled");
    if (!("added" in end))
      return { ok: true, added: false, why: notAdded(end) } satisfies ComputerAddReply;
    // Added already, its kept session still good: connected, never added.
    return end.already
      ? ({
          ok: true,
          added: false,
          why: `${end.added} was already added, and is connected as it was.`,
        } satisfies ComputerAddReply)
      : ({ ok: true, added: end.added } satisfies ComputerAddReply);
  }),
  /** An agent's `matter_computer_rename`: this computer's name, icon or
   * both, as the person's own Rename keeps a name, asking nobody. */
  rename: Effect.fn("AgentComputers.rename")(function* (change: ComputerChange) {
    if (change.name === undefined && change.icon === undefined)
      return yield* new ComputerUnchanged();
    const { name, icon } = yield* self.change(change);
    return { ok: true, name, icon } satisfies ComputerRenameReply;
  }),
  remove: Effect.fn("AgentComputers.remove")(function* (name: string, context: AskContext) {
    const [target, ...others] = (yield* computers.listed).filter((each) => each.name === name);
    if (!target) return yield* new ComputerNotNamed({ computer: name });
    if (others.length > 0) return yield* new ComputerNamedTwice({ computer: name });
    const view = yield* computers.view;
    const ask = removeAsk(target.name, "link", view.ok ? (view.helpers?.[target.id] ?? 0) : 0);
    const refusal = yield* personDecides(
      { title: ask.title, summary: ask.line, rows: [], danger: true, confirmLabel: "Remove" },
      `removing ${target.name}`,
      MATTER_REQUESTER,
      context,
    );
    if (refusal) return refusal;
    // The yes was to that computer, by its ID: one removed meanwhile is
    // removed nowhere, and no other takes its place.
    const { there } = yield* computers
      .remove(target.id)
      .pipe(Effect.catchTag("COMPUTER_NOT_ADDED", () => Effect.fail(new ComputersChanged())));
    return { ok: true, removed: true, there } satisfies ComputerRemoveReply;
  }),
  /**
   * An agent's `matter_computer_update`: the row's own Update, asked on the
   * person's card with the page's own words, the agents working there read
   * just before it. The yes is to that computer, by its ID, moving from the
   * release the card read to this one's: one that changed meanwhile is
   * asked nothing.
   */
  update: Effect.fn("AgentComputers.update")(function* (name: string, context: AskContext) {
    const [target, ...others] = (yield* computers.listed).filter((each) => each.name === name);
    if (!target) return yield* new ComputerNotNamed({ computer: name });
    if (others.length > 0) return yield* new ComputerNamedTwice({ computer: name });
    const behind = yield* computers.behind(target.id);
    if (behind?.older !== "there" || behind.there === undefined || behind.press.kind !== "ready")
      return yield* new ComputerNotUpdatable({
        state: behind
          ? sentences({ kind: "outdated", behind }, target.name)
          : `${target.name} runs this computer's Matter already.`,
      });
    const { here, there } = behind;
    const ask = updateAsk(target.name, here, behind.press.working);
    const refusal = yield* personDecides(
      { title: ask.title, summary: ask.line, rows: [], confirmLabel: "Update" },
      `updating ${target.name}`,
      MATTER_REQUESTER,
      context,
    );
    if (refusal) return refusal;
    const outcome = yield* computers
      .update(target.id, there, here)
      .pipe(
        Effect.catchTag("COMPUTER_NOT_ADDED", () =>
          Effect.fail(new ComputerUpdateChanged({ computer: target.name })),
        ),
      );
    switch (outcome.kind) {
      case "restarting":
        return {
          ok: true,
          restarting: here,
          next: `${MATTER_TOOLS.computers} says when ${target.name} runs it.`,
        } satisfies ComputerUpdateReply;
      case "refused":
        return yield* new ComputerUpdateRefused({
          state: sentences({ ...outcome, kind: "still", to: here }, target.name),
        });
      case "unanswered":
        return yield* new ComputerUpdateUnanswered({ computer: target.name });
      case "changed":
        return yield* new ComputerUpdateChanged({ computer: target.name });
    }
  }),
});
