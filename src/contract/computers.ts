import type { AgentStanding } from "../sdk/agent-state.ts";
import type { ComputerIcon } from "../sdk/computer-icons.ts";
import type { Problem } from "../sdk/problems.ts";

// Matter's own, never the kit's: what Matter's window reads of this computer
// and the others it reaches, added to `window.matter`'s type here so the
// kit's declarations, which quarks build against, stay without it.

/** Who a computer is, as its home keeps it: the random ID every other
 * computer knows it by, and its name (its host name's first label). */
interface Named {
  readonly id: string;
  readonly name: string;
}

/** A computer as a connection knows it: who it is, its icon (the person's
 * pick, else its system's), and the system it runs on,
 * `${process.platform}-${process.arch}`, once its own first frame said it
 * (none for one known only from the roster or what the device kept). No
 * record keeps the system. */
export interface Computer extends Named {
  readonly icon: ComputerIcon;
  readonly platform?: string;
}

const DEVICE_PREFIX = "Matter on ";
/** The name a computer's device goes by on each computer that computer
 * added, for its own name: given as it pairs there, and again by its window
 * as it connects there and as the person renames it. */
export const deviceNameOf = (computer: string): string => `${DEVICE_PREFIX}${computer}`;

/** What a person calls a paired device: a computer's own name for a device
 * that is a computer (it has a computer's ID), its device's name
 * (`deviceNameOf`) without its prefix; any other device's name as it is. */
export const shownDeviceName = (device: {
  readonly name: string;
  readonly computer?: string | undefined;
}): string =>
  device.computer !== undefined && device.name.startsWith(DEVICE_PREFIX)
    ? device.name.slice(DEVICE_PREFIX.length)
    : device.name;

/** A computer this one reaches, as Settings → Connections lists it: who it
 * said it is when it was added, its icon as it last said it (none until it
 * says one), the origin it is reached at, and whether the person turned it
 * off here (`off`), which nothing asks while it is. */
export interface ReachedComputer extends Named {
  readonly icon?: ComputerIcon;
  readonly origin: string;
  readonly off?: true;
}

/** The computers this one reaches: none can be listed, added or reached
 * while their record can't be read. */
export type ComputersView =
  | {
      readonly ok: true;
      readonly computers: readonly ReachedComputer[];
      /** How many helpers this computer's agents have open on each, by its
       * ID: none where none is. */
      readonly helpers?: Readonly<Record<string, number>>;
    }
  | { readonly ok: false; readonly problem: Problem };

/** What a press on a computer's row would meet there, as that computer
 * said it before any socket. */
export type Press =
  /** It restarts into this one's release once its own check has it ready:
   * what `working` of its agents are running stops. */
  | { readonly kind: "ready"; readonly working: number }
  /** It takes no updates: started from a terminal, a development run, or a
   * build without its release keys. */
  | { readonly kind: "atThatComputer" }
  /** Its Matter is too old to be asked. */
  | { readonly kind: "tooOld" }
  /** The release needs a new app there, which a person installs. */
  | { readonly kind: "newApp" }
  /** Its disk is too full for the update. */
  | { readonly kind: "noSpace" }
  /** This release stopped before it started there, so it runs its own again. */
  | { readonly kind: "didntStart" };

/** What a press can't do, by its kind. */
type Unpressable = Exclude<Press, { readonly kind: "ready" }>["kind"];

/**
 * Which side of two computers on different releases is older: neither, when
 * a development run is one of them (their builds differ, and its version is
 * only the hour it started); this one, which updates in its own Settings →
 * General; or the other, with its release (none when it is too old to say one) and what a
 * press would meet there.
 */
export type Behind =
  | { readonly older: "neither" }
  | {
      readonly older: "here";
      readonly here: string;
      readonly there: string;
    }
  | {
      readonly older: "there";
      readonly here: string;
      readonly there: string | undefined;
      readonly press: Press;
    };

/** A conversation's standings while a turn of it is under way, which a
 * restart cuts off: at work, waiting on the person within it, or on work it
 * started. The agents a computer says are working are those standing so. */
export const UNDER_WAY: ReadonlySet<AgentStanding> = new Set([
  "working",
  "waiting",
  "approval",
  "input",
]);

/** What a press to release `to` would meet at another computer, as the
 * sheet that updates several asks it before anything is sent: from the
 * release it runs, with what its press would meet there (`Press`); already
 * on `to` or newer (`current`); or a development run on either side, which
 * nothing updates from here (`devRun`). */
export type PressFor =
  | { readonly kind: "press"; readonly from: string | undefined; readonly press: Press }
  | { readonly kind: "current" }
  | { readonly kind: "devRun" };

/** What became of a press: the other computer restarts; no answer came by
 * `UPDATING_MS` (asleep, off the network, or still checking: whether it
 * restarts is unknown); it didn't, on release `version`, for `why`; or its
 * release changed since its row was read, so nothing was asked of it. */
export type UpdateOutcome =
  | { readonly kind: "restarting" }
  | { readonly kind: "unanswered" }
  | {
      readonly kind: "refused";
      readonly version: string;
      readonly why: Unpressable | "notReady" | "otherFormat";
    }
  | { readonly kind: "changed" };

/** How long a press waits for the other computer to say whether it
 * restarts, its own check and download included, and how long its row then
 * says "Updating…" before it reads as the computer stands. */
export const UPDATING_MS = 5 * 60_000;

/**
 * Where this device stands with a computer it reaches, the one type every
 * place reads: a try under way (`connecting`); its socket up, or the
 * computer answering who it is (`connected`); another release or build of
 * Matter there (`outdated`), with which side is older once it is read
 * (`behind`); that computer, on its own word, no longer letting this one in
 * (`unpaired`); another computer answering at its address (`another`);
 * nothing there that answers as Matter (`unreachable`); turned off here
 * (`off`); and a press of its Update, until `UPDATING_MS` after it: under
 * way, done, or refused on release `version`. Only `unreachable` and
 * `outdated` are tried again by themselves; `unpaired` and `another` wait
 * for the person, as their words say.
 */
export type Standing =
  | { readonly kind: "connecting" | "unpaired" | "another" | "off" }
  /** Its connection just lost, tried again by itself: said for
   * `RECONNECTING_FOR_MS` (`src/renderer/reach.ts`) before it reads as not
   * reachable, so a drop a relay or a network change makes reads as one
   * steady wait, with nothing to check yet. */
  | { readonly kind: "reconnecting" }
  /** Not reachable: tried again at an away computer's pace. `outside`: its
   * address is outside the person's own network now, so nothing is asked
   * of it (`hostStanding`). */
  | { readonly kind: "unreachable"; readonly outside?: true }
  /** Connected: with what its row shows when all is well, its system as
   * the computer said it (`platform`) and the host it is reached at. */
  | { readonly kind: "connected"; readonly platform?: string; readonly host?: string }
  /** Another release there. On a phone, whose page is its computers': its
   * app getting the page that computer offers now (`getting`); or, once it
   * has looked, another computer on the page's own release (`beside`). */
  | {
      readonly kind: "outdated";
      readonly behind?: Behind;
      readonly getting?: true;
      readonly beside?: string;
    }
  | { readonly kind: "updating" }
  | { readonly kind: "updated"; readonly version: string }
  | {
      readonly kind: "still";
      readonly version: string;
      readonly to: string;
      readonly why: Unpressable | "notReady" | "otherFormat";
    };

/**
 * Where a computer stands by the code of what failed as it was asked, the
 * one table the page's reach and the server's read for agents take: its own
 * word that it no longer lets this one in, another computer at its address,
 * another release; anything else (no answer, or one not Matter's, as a
 * gateway answers in front of a Matter that is quitting, starting or gone)
 * not reachable, tried again.
 */
export const standingOfFailure = (code: string | undefined): Standing => {
  switch (code) {
    case "COMPUTER_UNPAIRED":
      return { kind: "unpaired" };
    case "COMPUTER_NOT_THE_SAME":
      return { kind: "another" };
    case "COMPUTER_OUTDATED":
      return { kind: "outdated" };
    case "COMPUTER_OUTSIDE_NETWORK":
      return { kind: "unreachable", outside: true };
    default:
      return { kind: "unreachable" };
  }
};

/** A computer's system in a word a person knows, from the `platform` it
 * says (`${process.platform}-${process.arch}`); none for one Matter doesn't
 * run on, or one not said yet. */
export const systemOf = (platform: string | undefined): string | undefined => {
  switch (platform?.split("-")[0]) {
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    case "win32":
      return "Windows";
    default:
      return undefined;
  }
};

/** How the device in front adds a computer, which says how it adds one
 * again: Matter on a computer by its link, a phone through its app's
 * pairing screen, by a code. */
export type Adds = "link" | "pairing";

/** What a press on a row can't do, and what the person does instead, for
 * release `to`: one short sentence, after the row's state. None for `to`
 * where the release is said already (the sheet that updates several, whose
 * title names it). */
export const unpressed = (
  why: Unpressable | "notReady" | "otherFormat",
  to: string | undefined,
): string => {
  const release = to === undefined ? "It" : `Matter ${to}`;
  switch (why) {
    case "atThatComputer":
      return "Update Matter at that computer.";
    case "tooOld":
      return "Too old to update from here: update it at that computer.";
    case "newApp":
      return `${release} needs a new app there: install it at that computer.`;
    case "noSpace":
      return "Its disk is too full for it.";
    case "didntStart":
      return `${release} didn't start there: update it at that computer.`;
    case "notReady":
      return to === undefined
        ? "It has nothing to update to yet."
        : `It has no Matter ${to} to update to yet.`;
    case "otherFormat":
      return `${release} can't open its files as they are: update it at that computer.`;
  }
};

/** Another release there, as its words say it once its side is read: its
 * state and one sentence, a version only where it is the point (this one's
 * is in Settings → General). */
const outdatedWords = (
  { behind, getting, beside }: Extract<Standing, { kind: "outdated" }>,
  name: string,
  adds: Adds,
) => {
  if (getting) return { short: "Getting Matter…", said: `Getting Matter from ${name}…` };
  if (behind?.older === "here")
    return {
      short: "This computer needs an update",
      said: "This computer needs an update.",
      check: `${name} runs ${behind.there}.`,
    };
  if (behind?.older === "there")
    return {
      short: "Needs an update",
      said: `${name} needs an update.`,
      check:
        behind.press.kind === "ready" && behind.there !== undefined
          ? `It runs ${behind.there}.`
          : unpressed(behind.press.kind === "ready" ? "tooOld" : behind.press.kind, behind.here),
    };
  return {
    short: "Needs an update",
    said: `${name} needs an update.`,
    // A phone runs no Matter: its page is one of its computers', so
    // another computer on its release is what differs from this one.
    check:
      adds !== "pairing"
        ? `Update Matter on ${name} or here, so both run the same version.`
        : beside
          ? `Update Matter on ${name} or ${beside}, so both run the same version.`
          : `Update Matter on ${name}.`,
  };
};

/** A connected computer's state with its system, as a card says it, its
 * host left to its name's hover ("Connected · Linux"). */
export const connectedShort = (platform: string | undefined): string =>
  ["Connected", systemOf(platform)].filter((part) => part !== undefined).join(" · ");

/**
 * Where this device stands with a computer, in the words every place that
 * says it uses (Settings → Connections' card, a window of a computer that is
 * away, home's line for it, Matter's agent): `short` for a row, `said` as a
 * sentence, and the one line of what to check (`check`), which a computer
 * that is fine has none of.
 */
export function standingWords(
  standing: Standing,
  name: string,
  adds: Adds,
): { readonly short: string; readonly said: string; readonly check?: string } {
  switch (standing.kind) {
    case "connected":
      return {
        short: [connectedShort(standing.platform), standing.host]
          .filter((part) => part !== undefined)
          .join(" · "),
        said: `${name} is connected.`,
      };
    case "unreachable":
      return {
        short: "Not reachable",
        said: `${name} isn't reachable.`,
        // The name is in what it is said beside: the advice keeps to what to check.
        check: standing.outside
          ? "Its address is outside your Tailscale network now, so Matter doesn't connect to it."
          : `Check Matter on ${name} and Tailscale on both.`,
      };
    case "outdated":
      return outdatedWords(standing, name, adds);
    case "another":
      return {
        short: "Another computer answers there",
        said: `Another computer answers where ${name} did.`,
        // A new link at its address replaces its row; a phone's app pairs anew.
        check:
          adds === "pairing"
            ? "Remove it here, then pair it again with a new code from it."
            : `Remove ${name} or pair ${name} again in Settings → Connections.`,
      };
    case "unpaired":
      return adds === "pairing"
        ? {
            short: "No longer lets this phone in",
            said: `${name} no longer lets this phone in.`,
            check: "Pair it again with a new code from its Settings → Connections.",
          }
        : {
            short: "No longer lets this computer in",
            said: `${name} no longer lets this computer in.`,
            check: `Pair ${name} again in Settings → Connections.`,
          };
    case "connecting":
      return { short: "Connecting…", said: `Connecting to ${name}…` };
    case "reconnecting":
      return { short: "Reconnecting…", said: `Reconnecting to ${name}…` };
    case "off":
      return {
        short: "Off here",
        said: `${name} is off here.`,
        check: "Matter doesn't connect to it until it is on again.",
      };
    case "updating":
      return { short: "Updating…", said: `Updating Matter on ${name}…` };
    case "updated":
      return { short: "Updated", said: `${name} runs Matter ${standing.version} now.` };
    case "still":
      return {
        short: `Still on ${standing.version}`,
        said: `${name} is still on Matter ${standing.version}.`,
        check: unpressed(standing.why, standing.to),
      };
  }
}

/** One line of a computer's words: where it stands, then what to check. */
export const lineOf = ({ short, check }: { readonly short: string; readonly check?: string }) =>
  check ? `${short}. ${check}` : short;

/** A computer's row line, and Matter's agent's: where it stands, then what to check. */
export const standingLine = (standing: Standing, name: string, adds: Adds) =>
  lineOf(standingWords(standing, name, adds));

/** That what runs on a computer stops as it restarts, always (an agent may
 * start between the read and the yes), then the agents working on it now,
 * read just before, when there are any: the one wording of Update's
 * question and of each line of the sheet that updates several. */
export const whatStops = (working: number) => `what runs there stops.${workingNow(working)}`;

/** The agents working on a computer now, as one sentence after another:
 * nothing when none are. The count keeps to its noun (a no-break space), so
 * a narrow question never ends a line on the number. */
export const workingNow = (working: number) =>
  working === 0
    ? ""
    : ` ${working === 1 ? "1\u00a0agent is" : `${working}\u00a0agents are`} working on it now.`;

/** What a press of Update asks first, on the page and on an agent's card:
 * what it restarts into and what stops there (`whatStops`). */
export const updateAsk = (name: string, to: string, working: number) => ({
  title: `Update Matter on ${name}?`,
  line: `${name} restarts into Matter ${to}, and ${whatStops(working)}`,
});

/** What Restart in Settings → About asks first on a page that isn't that
 * computer's own window: Update's line (`updateAsk`). */
export const restartAsk = (name: string, to: string, working: number) => ({
  title: `Restart Matter on ${name}?`,
  line: updateAsk(name, to, working).line,
});

/** What Remove asks first, on the page and on an agent's card: with the
 * subagents this computer's agents have at work there (`helpers`), which
 * are asked to stop first where that computer answers (it may go away before
 * the yes), and may keep working there where it doesn't (Remove still asks);
 * where that isn't known (an agent's card), both. */
/** What Remove did there: this computer's pairing there ended now, or had
 * ended already (its not-paired answer); `unconfirmed` (any answer but the two
 * that confirm, no answer in time, or a phone that held no session to ask
 * with), so whether it still lists this one isn't known; or nothing was asked
 * there (the computer is off here, as off means, or this is a device that ends
 * no pairing of its own there). */
export type Removed = {
  readonly there: "unpaired" | "already" | "unconfirmed" | "notAsked";
};

/** Remove's last words where its outcome there leaves the person something
 * to do; none where the pairing there has ended. */
export function removedWords(
  removed: Removed,
  name: string,
  what: "computer" | "device",
): string | undefined {
  switch (removed.there) {
    case "unpaired":
    case "already":
      return undefined;
    case "unconfirmed":
      return `${name} didn't confirm, so whether it still lists this ${what} in its Settings → Connections isn't known: look there.`;
    case "notAsked":
      return `${name} wasn't asked, so it still lists this ${what} in its Settings → Connections: unpair it there.`;
  }
}

/** How long Remove's steps take at most: its helpers' admitted work
 * settling, the follow naming none, ending this computer's pairing there,
 * and writing the record. An agent's Remove waits for all of them. */
export const REMOVE_SETTLE_MS = 10_000;
export const REMOVE_ASK_MS = 5_000;
export const UNPAIR_THERE_MS = 5_000;
export const REMOVE_WITHIN_MS = REMOVE_SETTLE_MS + REMOVE_ASK_MS + UNPAIR_THERE_MS + 5_000;

export const removeAsk = (
  name: string,
  adds: Adds,
  helpers = 0,
  there: "answers" | "away" | "unknown" = "unknown",
) => {
  const one = helpers === 1;
  const work = `${one ? "1 subagent" : `${helpers} subagents`} this computer started ${one ? "works" : "work"} there`;
  const then =
    there === "answers"
      ? `, and ${one ? "is" : "are"} asked to stop first.`
      : there === "away"
        ? `; ${name} isn't connected, so ${one ? "it" : "they"} may keep working there.`
        : `: ${one ? "it stops" : "they stop"} first if ${name} answers, else ${one ? "it" : "they"} may keep working there.`;
  return {
    title: `Remove ${name}?`,
    line: `${
      adds === "link"
        ? `${name}'s windows close. Adding ${name} again needs approval on ${name}.`
        : `${name}'s windows close. Pairing ${name} again needs a new code from ${name}.`
    }${helpers === 0 ? "" : ` ${work}${then}`}`,
  };
};

/** How long a computer whose knock was refused or went unanswered waits
 * before it may knock again from the same address: one card at a time,
 * never a stream. The knocking page says it, and offers a retry after it. */
export const KNOCK_AGAIN_MS = 60_000;

/** A computer of the person's own on their Tailscale network that answers
 * as Matter does, not added here: its machine name there, and its name on
 * the network (`peer`), which a knock names. */
export interface FoundComputer {
  readonly name: string;
  readonly peer: string;
}

/** What Add a computer shows of the person's Tailscale network: still
 * looking, as it opens; the computers found; or why Tailscale couldn't be
 * read here (missing, signed out, not answering), in its own words. */
export type FoundView =
  | { readonly kind: "looking" }
  | { readonly kind: "found"; readonly computers: readonly FoundComputer[] }
  | { readonly kind: "failed"; readonly problem: Problem };

/** An agent's ask that the person add a computer, by its ID, as Matter's
 * window hears it: asked, or ended unanswered (its call cancelled). */
export type AddAskSaid = { readonly ask: string } | { readonly ended: string };

/** One socket's way into another computer: its door's address, `wss:` (or
 * `ws:` on loopback), and a ticket the upgrade spends, good for a minute. */
export interface ComputerTicket {
  readonly door: string;
  readonly ticket: string;
}

declare module "../sdk/desktop.ts" {
  interface DesktopBridge {
    /** The computer Matter runs on: who it is to every other computer, as
     * the connection's first frame said it. */
    computer: Computer;
    /** Hears who it is each time the person renames it or picks its icon. */
    onComputer(listener: (computer: Computer) => void): () => void;
    /** The other computers this one reaches, by the session it keeps for
     * each (Matter's window alone asks; any other connection is refused), and
     * this computer's own `rename` and `icon`, which a paired device may ask too. */
    computers: {
      /** The computers now. */
      snapshot(): Promise<ComputersView>;
      /** The computers each time one is added or removed. */
      onChange(listener: (view: ComputersView) => void): () => void;
      /** Adds the computer whose pairing link `link` is, as a device of it
       * named "Matter on <this computer>": `code` is the four digits this
       * page shows while the person answers that computer's card, and `ask`
       * the agent's ask the sheet was shown for, if it was; `pairs` the
       * computer whose Pair again this is, whose link alone it takes. Answers
       * once it is paired, or with why not. */
      add(
        link: string,
        code: string,
        ask: string | null,
        pairs: string | null,
        signal: AbortSignal,
      ): Promise<ReachedComputer>;
      /** Adds the computer `peer` names on the person's Tailscale network
       * (its name there, or its address) with no link: it asks there,
       * showing `code` on its card, and answers once the person presses
       * Allow there and it says who it is, or with why not. `ask` is as
       * `add`'s; `expects`, a card's computer by its ID, refuses any other
       * that answers there, keeping nothing. */
      knock(
        peer: string,
        code: string,
        ask: string | null,
        expects: string | null,
        signal: AbortSignal,
      ): Promise<ReachedComputer>;
      /** The computer of the person's own that `peer` (a name on their
       * Tailscale network, or one of its addresses) is now: its name there,
       * which a knock at it names, and its machine name. */
      knockAt(peer: string): Promise<FoundComputer>;
      /** Lets computer `id`, added here, open this one: it is handed a
       * one-use link of this computer's, which no page sees, and adds this
       * one with it. Answers once it has, or with why not. */
      letIn(id: string): Promise<void>;
      /** The computers of the person's own found on their Tailscale network,
       * as Add a computer shows them; read while it is open. */
      found(): Promise<FoundView>;
      /** Hears each change of what is found, while Add a computer is open. */
      onFound(listener: (view: FoundView) => void): () => void;
      /** Hears an agent's ask that the person add a computer, by its ID, and
       * that ask ending unanswered: only Matter's window hears it. */
      onAddAsked(listener: (said: AddAskSaid) => void): () => void;
      /** Add a computer shows, for agent's ask `ask` or the person's own:
       * no window reaches an agent until it closes. */
      addShown(ask: string | null): Promise<void>;
      /** That sheet closed. */
      addClosed(ask: string | null): Promise<void>;
      /** The page showed no sheet for `ask`: the first-open screens hold it
       * (`away`), or the person is adding a computer already (`busy`). */
      addDeclined(ask: string, why: "away" | "busy"): Promise<void>;
      /** Forgets computer `id`'s session here, having ended this one's
       * pairing there if it answered in time: else its own Remote access
       * still lists this one until it is unpaired there. */
      remove(id: string): Promise<Removed>;
      /** Turns computer `id` on or off here: off, nothing asks it until it
       * is on again, and it stays paired. */
      turn(id: string, on: boolean): Promise<void>;
      /** A socket's way into computer `id`, once it says it is still `id`
       * and runs this one's release. */
      ticket(id: string): Promise<ComputerTicket>;
      /** Which side of this computer and `id` is older, and what a press of
       * its Update would meet there, none when both run the same Matter:
       * read each time its row stands outdated, and again as the press
       * asks, for the agents working there. */
      behind(id: string): Promise<Behind | null>;
      /** Computer `id` told this page's connection to it that it goes by
       * another name: it is asked who it is, and the name it says is kept
       * here at once, for its row, this computer's log and its failures. */
      named(id: string): Promise<void>;
      /** This page gave up its connection to computer `id`: its checks went
       * unanswered, or it closed, with `underWay` requests on their way. A
       * line in this computer's log; its next ticket says it is back. */
      lost(id: string, why: "unanswered" | "closed", underWay: number): Promise<void>;
      /** Asks computer `id`, while it runs release `from`, to restart into
       * this one's release `to`, once its own check has it ready. */
      update(id: string, from: string, to: string): Promise<UpdateOutcome>;
      /** What a press of computer `id` to release `to` would meet there,
       * read once as the sheet that updates several computers opens. */
      pressFor(id: string, to: string): Promise<PressFor>;
      /** How many of this computer's agents are working now, counted as
       * another computer reads it before a press. */
      working(): Promise<number>;
      /** Gives this computer the name the person chose: every page connected
       * to it hears it (`onComputer`), and every computer that added it takes
       * it as its window's connection hears it, else the next time it asks. */
      rename(name: string): Promise<Computer>;
      /** Gives this computer the icon the person picked, told and taken as
       * its name is (`rename`). */
      icon(icon: ComputerIcon): Promise<Computer>;
    };
  }
}
