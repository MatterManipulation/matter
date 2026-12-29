import type { IncomingHttpHeaders } from "node:http";
import type { WebSocket } from "@effect/platform-node/NodeWS";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { ComputerToolCall } from "../agent/protocol.ts";
import {
  COMPUTER_ANSWER_MAX_BYTES,
  COMPUTER_HELPERS_PATH,
  COMPUTER_TOOL_PATH,
  type ComputerHelpersAnswer,
  type ComputerHelpersAsked,
  type ComputerToolAnswer,
  type ComputerToolAsked,
} from "../contract/computer-agents.ts";
import {
  computerHelpersAnswerSchema,
  computerHelpersAskedSchema,
  computerToolAnswerSchema,
  computerToolAskedSchema,
} from "../contract/computer-agents-schema.ts";
import {
  COMPUTER_ADD_BACK_PATH,
  COMPUTER_LOOPBACK_PATH,
  COMPUTER_PATH,
  COMPUTER_TICKET_PATH,
  COMPUTER_UNPAIR_PATH,
  COMPUTER_UPDATE_PATH,
  PAIR_PATH,
  saysNotPaired,
} from "../contract/computer-paths.ts";
import {
  type Behind,
  type ComputersView,
  type ComputerTicket,
  deviceNameOf,
  type Press,
  type PressFor,
  REMOVE_ASK_MS,
  REMOVE_SETTLE_MS,
  type ReachedComputer,
  type Removed,
  type Standing,
  standingOfFailure,
  UNPAIR_THERE_MS,
  UPDATING_MS,
  type UpdateOutcome,
} from "../contract/computers.ts";
import { doorClient } from "../contract/door-client.ts";
import { asked, forwarded, OutsideNetwork, type Target, upgraded } from "../contract/forwarded.ts";
import { hostKind, loopbackHost } from "../contract/own-network.ts";
import { computerOrigins, ORIGINS, type Origins, originsAt } from "../contract/page-files.ts";
import { holdSocket, UNPAIRED_CLOSE } from "../contract/start.ts";
import type { Connection } from "../door/connection.ts";
import { ADD_SHEET, Devices, type LinkEnd } from "../door/devices.ts";
import { sessionCookieName } from "../door/session.ts";
import type { TailnetFailure, TailscaleFunnelOn, TailscaleTaken } from "../door/tailnet.ts";
import { ThisComputer } from "../home/computer.ts";
import {
  type ComputersUnreadable,
  openComputers,
  type ReachedRecord,
  reachedSchema,
  writeComputers,
} from "../home/computers.ts";
import type { DevicesUnreadable } from "../home/devices.ts";
import type { Unsaved } from "../home/file.ts";
import { HomeFiles } from "../home/home-files.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { type ComputerIcon, ComputerIconSchema } from "../sdk/computer-icons.ts";
import { compareVersions } from "../sdk/date-version.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { problemOf } from "../sdk/problems.ts";
import { Updates } from "../updates/updates.ts";

const ELSEWHERE = "Settings → Connections on that computer";

/** What the person gave isn't a pairing link. */
class ComputerLinkUnreadable extends matterFailure<ComputerLinkUnreadable>()(
  "COMPUTER_LINK_UNREADABLE",
  {
    // Said once: the sheet's own words already say where the link comes from.
    message: "That isn't a pairing link.",
  },
) {}

/** The other computer refused the link: used, replaced, past its five
 * minutes, or the person refused this computer on its card. It says one
 * thing for all, as Matter's phone app does. */
class ComputerLinkRefused extends matterFailure<ComputerLinkRefused>()("COMPUTER_LINK_REFUSED", {
  message: "That link no longer works, or the other computer refused this one.",
  guidance: `Make a new link in ${ELSEWHERE}, then add it again.`,
}) {}

/** The other computer refused this one's knock on its card, or didn't take
 * it: Remote access off there, or a knock from here refused within the minute. */
class ComputerKnockRefused extends matterFailure<ComputerKnockRefused>()("COMPUTER_KNOCK_REFUSED", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} didn't let this computer in.`,
  guidance: "Press Allow there when it shows the same code.",
}) {}

/** Nobody answered the knock's card there in two minutes. */
class ComputerKnockUnanswered extends matterFailure<ComputerKnockUnanswered>()(
  "COMPUTER_KNOCK_UNANSWERED",
  {
    fields: { computer: Schema.String },
    message: ({ computer }) => `${computer} didn't answer in two minutes.`,
    guidance: "You can ask it again in a minute.",
  },
) {}

/** The other computer takes no knock from this one within a minute of one
 * it didn't let in: nobody was asked this time. */
class ComputerKnockWaits extends matterFailure<ComputerKnockWaits>()("COMPUTER_KNOCK_WAITS", {
  fields: { computer: Schema.String },
  message: ({ computer }) =>
    `${computer} takes another ask from this computer only after a minute.`,
  guidance: "Try again in a minute.",
}) {}

/** Another computer's knock waits on a card there. */
class ComputerKnockBusy extends matterFailure<ComputerKnockBusy>()("COMPUTER_KNOCK_BUSY", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} is answering another computer now.`,
  guidance: "Try again in a moment.",
}) {}

/** The computer didn't add this one back with the link handed to it: it
 * couldn't reach this computer, or answered something else. */
class ComputerLetInFailed extends matterFailure<ComputerLetInFailed>()("COMPUTER_LET_IN_FAILED", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} couldn't add this computer.`,
  guidance: "Check that Remote access is on here and that it is reachable, then try again.",
}) {}

/** The link is this computer's own. */
class ComputerIsThisOne extends matterFailure<ComputerIsThisOne>()("COMPUTER_IS_THIS_ONE", {
  message: "That link is this computer's own.",
  guidance: "Make the link on the computer you want to add.",
}) {}

/** The computer is already added here. */
class ComputerAlreadyAdded extends matterFailure<ComputerAlreadyAdded>()("COMPUTER_ALREADY_ADDED", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} is already added.`,
}) {}

/** Pair again on `row`'s row was given the link of another computer. */
class ComputerLinkOfAnother extends matterFailure<ComputerLinkOfAnother>()(
  "COMPUTER_LINK_OF_ANOTHER",
  {
    fields: { computer: Schema.String, row: Schema.String },
    message: ({ computer, row }) => `That link is ${computer}'s, not ${row}'s.`,
    guidance: ({ row }) => `Make the link on ${row}, in Settings → Connections there.`,
  },
) {}

/** A link at an address outside the person's own network: nothing was
 * asked of it. */
class ComputerLinkOutside extends matterFailure<ComputerLinkOutside>()("COMPUTER_LINK_OUTSIDE", {
  message: "That link isn't for a computer in your Tailscale network.",
  guidance: "Make the link on a computer of yours that is on your Tailscale network.",
}) {}

/** A computer added whose address is outside the person's own network now:
 * nothing is asked of it, and it stands not reachable, saying why. */
class ComputerOutsideNetwork extends matterFailure<ComputerOutsideNetwork>()(
  "COMPUTER_OUTSIDE_NETWORK",
  {
    fields: { computer: Schema.String },
    message: ({ computer }) => `${computer}'s address is outside your Tailscale network now.`,
    guidance: ({ computer }) =>
      `Matter doesn't connect outside your Tailscale network. Remove ${computer} and add ${computer} again.`,
  },
) {}

/** Not reached: refused as outside the person's own network, or no answer. */
const notReached = (computer: string) => (outside: boolean) =>
  outside ? new ComputerOutsideNetwork({ computer }) : new ComputerUnreachable({ computer });

/** Nothing answered at the computer's address. */
class ComputerUnreachable extends matterFailure<ComputerUnreachable>()("COMPUTER_UNREACHABLE", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `Matter couldn't reach ${computer}.`,
  guidance:
    "Check that Matter is running there, with Remote access on, and that both computers are on your Tailscale network.",
}) {}

/** The request reached the computer and no answer came: what it asked
 * may have been done there. Told apart from `COMPUTER_UNREACHABLE`, which
 * never reached it, as a page tells `COMPUTER_DIDNT_ANSWER` from
 * `COMPUTER_AWAY`. */
class ComputerDidntAnswer extends matterFailure<ComputerDidntAnswer>()("COMPUTER_DIDNT_ANSWER", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} didn't answer, so whether it did that isn't known.`,
  // Any call through its door: a subagent's start or message, or a quark's.
  agentGuidance: `Check what it did there before you ask the same again: a subagent with ${MATTER_TOOLS.subagentRead}, a quark with ${MATTER_TOOLS.quarkCall} and on.`,
}) {}

/** The computer answered, but not as Matter does. */
class ComputerAnsweredWrong extends matterFailure<ComputerAnsweredWrong>()(
  "COMPUTER_ANSWERED_WRONG",
  {
    fields: { computer: Schema.String },
    message: ({ computer }) => `${computer} didn't answer as Matter does.`,
    guidance: "Look at Settings → Connections there, then try again.",
  },
) {}

/** Another computer's answer exceeded `COMPUTER_ANSWER_MAX_BYTES` while reading
 * from the HTTP response stream; reading stopped before buffering past the cap. */
class AnswerTooLarge extends Error {}

class ComputerAnswerTooLarge extends matterFailure<ComputerAnswerTooLarge>()("RESULT_TOO_LARGE", {
  fields: { computer: Schema.String },
  unsent: ["computer"],
  message: ({ computer }) => `The answer from ${computer} was too large to send between computers.`,
  guidance: "Capture one window instead of all of Matter, or ask for a smaller result.",
}) {}

/** No computer of that ID is added here. */
export class ComputerNotAdded extends matterFailure<ComputerNotAdded>()("COMPUTER_NOT_ADDED", {
  message: "That computer isn't added here.",
  agentGuidance: `${MATTER_TOOLS.computers} lists those added here.`,
}) {}

/** The computer no longer lets this one in: it ended this one in its
 * Remote access, or it was unused for 400 days. */
class ComputerUnpaired extends matterFailure<ComputerUnpaired>()("COMPUTER_UNPAIRED", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} no longer lets this computer in.`,
  guidance: ({ computer }) => `Pair ${computer} again in Settings → Connections.`,
}) {}

/** The person turned the computer off here: nothing is asked of it. */
export class ComputerOff extends matterFailure<ComputerOff>()("COMPUTER_OFF", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} is off here.`,
  guidance: "Press Connect on its card in Settings → Connections.",
}) {}

/** The computer runs another release of Matter, or another build where a
 * development run is one of the two: no socket opens between them. */
export class ComputerOutdated extends matterFailure<ComputerOutdated>()("COMPUTER_OUTDATED", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `${computer} runs another version of Matter.`,
  guidance: "Update the older one, so both run the same version.",
}) {}

/** Another computer answers at the address this one was added at. */
class ComputerNotTheSame extends matterFailure<ComputerNotTheSame>()("COMPUTER_NOT_THE_SAME", {
  fields: { computer: Schema.String },
  message: ({ computer }) => `Another computer answers where ${computer} did.`,
  guidance: ({ computer }) =>
    `Remove ${computer} or pair ${computer} again in Settings → Connections.`,
}) {}

export type AddFailure =
  | ComputerNotTheSame
  | ComputerLinkUnreadable
  | ComputerLinkRefused
  | ComputerKnockRefused
  | ComputerKnockUnanswered
  | ComputerKnockBusy
  | ComputerKnockWaits
  | ComputerIsThisOne
  | ComputerAlreadyAdded
  | ComputerLinkOfAnother
  | ComputerLinkOutside
  | ComputerNotAdded
  | ComputerUnreachable
  | ComputerOutsideNetwork
  | ComputerAnsweredWrong
  | ComputersUnreadable
  | Unsaved;
export type TicketFailure =
  | ComputerOff
  | ComputerNotAdded
  | ComputerUnreachable
  | ComputerOutsideNetwork
  | ComputerAnsweredWrong
  | ComputerUnpaired
  | ComputerNotTheSame
  | ComputerOutdated;
/** Why which side is older, or a press, couldn't be read or asked. */
export type BehindFailure =
  | ComputerOff
  | ComputerNotAdded
  | ComputerUnreachable
  | ComputerOutsideNetwork
  | ComputerAnsweredWrong
  | ComputerUnpaired
  | ComputerNotTheSame;

/** What became of an agent's ask that the person add a computer: the
 * computer they added in its sheet, by its name, `already` where it was
 * added already and is connected as it was; how the sheet ended (closed,
 * another ask took its place, the window's connection went), with the code
 * of the last refusal it showed; or why the page didn't show it (`away`: the
 * first-open screens hold the window; `busy`: the person is adding one
 * already). Nothing of its link, code or host. */
export type AddEnd =
  | { readonly added: string; readonly already?: true }
  | { readonly ended: "closed" | "replaced" | "gone"; readonly failed?: AddFailure["_tag"] }
  | { readonly ended: "away" }
  | { readonly ended: "busy" };

/** The computer an add must reach, by the ID it says and its name. */
export interface Expected {
  readonly id: string;
  readonly name: string;
  /** Whether what asked for the add still may, read again just before the
   * computer is kept: an add-back's session, unpaired meanwhile, keeps none. */
  readonly still?: Effect.Effect<boolean>;
}

/** One agent's ask, by its ID, which only the sheet shown for it sends:
 * `shown` hears that the page shows it, `ends` what became of it. */
export interface AddAsk {
  readonly id: string;
  readonly shown: Deferred.Deferred<void>;
  readonly ends: Deferred.Deferred<AddEnd>;
}
interface AskedAdd extends AddAsk {
  readonly failed?: AddFailure["_tag"];
}

/** The most a knock waits for its answer: the two minutes the other
 * computer's card waits, and the way there and back. */
const KNOCK_WITHIN = Duration.seconds(135);

/** The most a computer takes to add this one back: its pair post here and
 * its read of who this one is, each within `ANSWER_WITHIN`, and the way. */
const LET_IN_WITHIN = Duration.seconds(30);

/** How long a computer has to answer who it is, or sell a ticket: one
 * asleep on the Tailscale network accepts nothing and refuses nothing, and
 * the person reads it as not reachable by then. */
const ANSWER_WITHIN = Duration.seconds(10);
/** How long `standings` gives one whose last ticket failed: enough for one
 * back on a slow link, whose first answer takes about three round trips. */
const AWAY_ANSWER_WITHIN = Duration.seconds(2);

/** How long Remove gives the computer it removes to end this one's pairing
 * there: once, and Remove goes on. */
const UNPAIR_THERE = Duration.millis(UNPAIR_THERE_MS);
/** The most Remove waits for its helpers there to stop: their admitted work
 * settling, then the follow naming none (`REMOVE_WITHIN_MS`). */
const REMOVE_STOP = Duration.millis(REMOVE_SETTLE_MS + REMOVE_ASK_MS);
/** `exchange` given up past `within`, by the clock, as unreachable. */
const inTime =
  (computer: string, within = ANSWER_WITHIN) =>
  <A, E>(exchange: Effect.Effect<A, E>) =>
    Effect.timeoutOrElse(exchange, {
      duration: within,
      orElse: () => Effect.fail(new ComputerUnreachable({ computer })),
    });

/** A path and query asked of another computer. */
interface Asked {
  readonly pathname: string;
  readonly search: string;
}

/** The headers that name the origins a page loads under: a disk file's
 * CORS, and a document's policy. */
const NAMING = ["access-control-allow-origin", "content-security-policy"];

/**
 * `answer` as this page reads it: the other computer answered its device
 * with the origins of a browser at its own origin (`from`), and this page
 * loads it under `to`, so each source that is exactly one of `from`'s, in
 * the headers that name one, becomes `to`'s.
 */
export const asThisPage = (answer: Response, from: Origins, to: Origins): Response => {
  const renamed = new Map(ORIGINS.map((origin) => [from[origin], to[origin]] as const));
  const headers = new Headers(answer.headers);
  for (const name of NAMING) {
    const value = headers.get(name);
    if (value !== null)
      headers.set(
        name,
        value
          .split(/(\s+|;)/)
          .map((token) => renamed.get(token) ?? token)
          .join(""),
      );
  }
  return new Response(answer.body, { status: answer.status, headers });
};

/** Where another computer's origin is asked: the origin itself, over the
 * tailnet, in Matter; an address of a test's own on loopback in a test. */
export type Reach = (origin: string) => URL;
const directly: Reach = (origin) => new URL(origin);

/** A pairing link's origin and token: `https://<name>:<port>/pair#<token>`. */
const linkOf = (link: string): { readonly origin: string; readonly token: string } | undefined => {
  try {
    const url = new URL(link.trim());
    const token = url.hash.slice(1);
    return url.protocol === "https:" && url.pathname === PAIR_PATH && token
      ? { origin: url.origin, token }
      : undefined;
  } catch {
    return undefined;
  }
};

/** The port a session's cookie is named for: the origin's. */
const portOf = (origin: string) => Number(new URL(origin).port || 443);

/** The token `set-cookie` gives under `name`, if it gives one. */
const cookieOf = (headers: IncomingHttpHeaders, name: string): string | undefined => {
  for (const cookie of headers["set-cookie"] ?? []) {
    const [pair = ""] = cookie.split(";");
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
  }
  return undefined;
};

/** What came back of one exchange: its status, headers and body. */
interface Exchanged {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

/** One bounded HTTP request sent to a paired computer over its session,
 * independent of Matter's build hash (used by cross-release versioned routes
 * such as skills sync). */
export interface PeerExchange {
  readonly method: "GET" | "POST";
  readonly pathname: string;
  readonly search?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Buffer | string;
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

export type PeerExchangeOutcome =
  | {
      readonly kind: "answered";
      readonly status: number;
      readonly headers: IncomingHttpHeaders;
      readonly body: Buffer;
    }
  | { readonly kind: "unpaired" }
  | { readonly kind: "unreachable" }
  | { readonly kind: "tooLarge" };

/** Sends one bounded, repeatable HTTP request to `target`, retrying once on a
 * kept connection closed unseen before any response headers arrived. */
const exchangedBounded = (
  target: Target,
  method: "GET" | "POST",
  headers: Readonly<Record<string, string>>,
  body: Buffer | string | undefined,
  maxBytes: number,
) =>
  Effect.tryPromise({
    try: (signal) =>
      new Promise<Exchanged>((answered, failed) => {
        const send = (fresh: boolean) => {
          let answering = false;
          const sent = asked(
            target,
            method,
            { ...headers },
            (response) => {
              answering = true;
              const parts: Buffer[] = [];
              let size = 0;
              let exceeded = false;
              response.on("data", (part: Buffer) => {
                if (exceeded) return;
                size += part.byteLength;
                if (size > maxBytes) {
                  exceeded = true;
                  parts.length = 0;
                  response.destroy();
                  failed(new AnswerTooLarge());
                  return;
                }
                parts.push(part);
              });
              response.on("error", (error) => {
                if (!exceeded) failed(error);
              });
              response.on("end", () => {
                if (!exceeded)
                  answered({
                    status: response.statusCode ?? 0,
                    headers: response.headers,
                    body: Buffer.concat(parts),
                  });
              });
            },
            signal,
            fresh,
          );
          sent.on("error", (error: NodeJS.ErrnoException) => {
            const closedUnseen =
              !fresh && sent.reusedSocket && !answering && CLOSED_THERE.has(error.code);
            if (!closedUnseen || signal.aborted) return failed(error);
            send(true);
          });
          sent.end(body);
        };
        send(false);
      }),
    catch: (cause) => ({ tooLarge: cause instanceof AnswerTooLarge }),
  });

/** What a follow's answer may take past its own `waitMs`: the way there
 * and back over the tailnet, and that computer's own reading. */
const FOLLOW_HEADROOM = Duration.seconds(15);

// A body that doesn't encode is this computer's own bug.
const encodeTool = (asked: ComputerToolAsked) =>
  Effect.orDie(Schema.encodeEffect(Schema.fromJsonString(computerToolAskedSchema))(asked));
const encodeHelpers = (asked: ComputerHelpersAsked) =>
  Effect.orDie(Schema.encodeEffect(Schema.fromJsonString(computerHelpersAskedSchema))(asked));

const decodeToolAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(computerToolAnswerSchema),
);
const decodeHelpersAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(computerHelpersAnswerSchema),
);

/** Node's codes for a connection the other side had already closed: reset,
 * or written into after it closed. */
const CLOSED_THERE: ReadonlySet<string | undefined> = new Set(["ECONNRESET", "EPIPE"]);

/** `text`, a JSON body, posted to `target`, failing with whether it was
 * refused as outside the person's own network when no answer comes:
 * `reached.opened` says whether its connection opened first. Interrupted,
 * the request is aborted. A `repeatable` one sent on a kept connection that
 * the other side had closed unseen (a computer that slept) goes once more,
 * on a connection of its own: Node's retry for kept connections
 * (`request.reusedSocket`). The reset doesn't prove it never arrived, so a
 * request that may change something there is never sent again. */
const posted = (
  target: Target,
  text: string,
  reached: { opened: boolean },
  repeatable: boolean,
  maxBytes = COMPUTER_ANSWER_MAX_BYTES,
) =>
  Effect.tryPromise({
    try: (signal) =>
      new Promise<Exchanged>((answered, failed) => {
        const send = (fresh: boolean) => {
          let answering = false;
          const sent = asked(
            target,
            "POST",
            { "content-type": "application/json" },
            (response) => {
              answering = true;
              const parts: Buffer[] = [];
              let size = 0;
              let exceeded = false;
              response.on("data", (part: Buffer) => {
                if (exceeded) return;
                size += part.byteLength;
                if (size > maxBytes) {
                  exceeded = true;
                  parts.length = 0;
                  response.destroy();
                  failed(new AnswerTooLarge());
                  return;
                }
                parts.push(part);
              });
              response.on("error", (error) => {
                if (!exceeded) failed(error);
              });
              response.on("end", () => {
                if (!exceeded)
                  answered({
                    status: response.statusCode ?? 0,
                    headers: response.headers,
                    body: Buffer.concat(parts),
                  });
              });
            },
            signal,
            fresh,
          );
          sent.on("socket", (socket) => {
            const opened = () => {
              reached.opened = true;
            };
            if (!socket.connecting) opened();
            else socket.once("connect", opened);
          });
          sent.on("error", (error: NodeJS.ErrnoException) => {
            // Only a kept connection closed there before any answer began:
            // one that had begun to answer, or a connection of the request's
            // own, may have done it there, and fails as it is.
            const closedUnseen =
              repeatable &&
              !fresh &&
              sent.reusedSocket &&
              !answering &&
              CLOSED_THERE.has(error.code);
            if (!closedUnseen || signal.aborted) return failed(error);
            // Whether this one opens says whether anything reached that computer.
            reached.opened = false;
            send(true);
          });
          sent.end(text);
        };
        send(false);
      }),
    catch: (cause) => ({
      outside: cause instanceof OutsideNetwork,
      tooLarge: cause instanceof AnswerTooLarge,
    }),
  });

/** What answers for a Matter that isn't there to: a 404 that isn't its own
 * word (`saysNotPaired`), and a gateway's 502, 503 and 504 (503 is also its
 * own answer while a press restarts it). */
const GATEWAY: ReadonlySet<number> = new Set([404, 502, 503, 504]);

/** One request of `target`, with `body`, on a connection of its own: one kept
 * from before a sleep or another network is dead unsaid, and would hold it up.
 * Interrupted, the request is aborted, as a page closing its request would.
 * Unreachable fails as `unreachable`. */
const exchange = <E>(
  target: Target,
  method: "GET" | "POST",
  unreachable: (outside: boolean) => E,
  body?: { readonly type: string; readonly text: string },
) =>
  Effect.tryPromise({
    try: (signal) =>
      new Promise<Exchanged>((answered, failed) => {
        const sent = asked(
          target,
          method,
          body ? { "content-type": body.type } : {},
          (response) => {
            const parts: Buffer[] = [];
            response.on("data", (part: Buffer) => parts.push(part));
            response.on("error", failed);
            response.on("end", () =>
              answered({
                status: response.statusCode ?? 0,
                headers: response.headers,
                body: Buffer.concat(parts),
              }),
            );
          },
          signal,
          true,
        );
        sent.on("error", failed);
        sent.end(body?.text);
      }),
    // Refused as outside the person's own network, or no answer.
    catch: (cause) => unreachable(cause instanceof OutsideNetwork),
  });

/** Who another computer says it is, read tolerantly for good: a field this
 * Matter doesn't know is ignored, and one it says after `build` may be
 * missing, as from a Matter before it was said. */
const saidSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  // An icon of a kind this Matter doesn't know is none, as one not said.
  icon: Schema.optional(Schema.String),
  build: Schema.String,
  version: Schema.optional(Schema.String),
  release: Schema.optional(Schema.Boolean),
  platform: Schema.optional(Schema.String),
  // Read tolerantly as the rest: a Matter that doesn't say it runs another,
  // which is what a read of it must still learn (`knownAs` requires it).
  you: Schema.optional(Schema.String),
});
type Said = typeof saidSchema.Type;
const isIcon = Schema.is(ComputerIconSchema);
/** The icon `said` names, when it is a kind this Matter knows. */
const iconOf = ({ icon }: Said): ComputerIcon | undefined => (isIcon(icon) ? icon : undefined);
const decodeSaid = Schema.decodeUnknownOption(Schema.fromJsonString(saidSchema));

/** What another computer says of its updates, as tolerantly: a status of a
 * kind this Matter doesn't know is one a press may meet. */
const updatesSaidFields = {
  updates: Schema.Struct({
    version: Schema.String,
    status: Schema.Struct({ kind: Schema.String }),
    ready: Schema.optional(Schema.Struct({ version: Schema.String, how: Schema.String })),
    didntStart: Schema.optional(Schema.String),
  }),
  working: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
};
const updatesSaidSchema = Schema.Struct(updatesSaidFields);
type UpdatesSaid = typeof updatesSaidSchema.Type;
const decodeUpdatesSaid = Schema.decodeUnknownOption(Schema.fromJsonString(updatesSaidSchema));
/** A press's answer: it restarts, or why not, with what it says of its updates. */
const decodeAnswer = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ restarts: Schema.Literal(true) }),
      Schema.Struct({
        restarts: Schema.Literal(false),
        refusal: Schema.String,
        ...updatesSaidFields,
      }),
    ]),
  ),
);

/** A press's body: the releases it asks from and to. */
const askedText = Schema.encodeSync(
  Schema.fromJsonString(Schema.Struct({ from: Schema.String, to: Schema.String })),
);

/** What a press on the row of a computer that says `said` of its updates
 * would meet there, for release `to`. */
const pressOf = ({ updates, working }: UpdatesSaid, to: string): Press => {
  const { status, ready, didntStart } = updates;
  if (status.kind === "off") return { kind: "atThatComputer" };
  if (didntStart === to) return { kind: "didntStart" };
  if (
    status.kind === "freshDownload" ||
    status.kind === "outOfReach" ||
    (ready?.version === to && ready.how === "install")
  )
    return { kind: "newApp" };
  if (status.kind === "noSpace") return { kind: "noSpace" };
  return { kind: "ready", working };
};

/** An add-back's body: the link, and nothing else. */
export const addBackSchema = Schema.Struct({
  link: Schema.String.check(Schema.isBetweenCodePoints(1, 2048)),
});
const addBackText = Schema.encodeSync(Schema.fromJsonString(addBackSchema));

const decodeTicket = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ticket: Schema.String,
      computer: Schema.optional(saidSchema),
    }),
  ),
);

/** What asking another computer's agents' routes can end in, before
 * their answer: off or not added here, never reached (`COMPUTER_UNREACHABLE`,
 * so surely not done), reached with no answer (`COMPUTER_DIDNT_ANSWER`, so
 * perhaps done), no longer paired, another build, or an answer this release
 * doesn't read. */
/** How long a computer's word that it runs another Matter holds before an
 * agent's ask checks it again. */
const ALIKE_FRESH_MS = 60_000;

/** What the person did to a computer that its agents' helpers hear. */
export type ComputerChange = "stop" | "removed" | "off" | "on";

export type AgentAskFailure =
  | ComputerNotTheSame
  | ComputerOff
  | ComputerNotAdded
  | ComputerUnreachable
  | ComputerOutsideNetwork
  | ComputerDidntAnswer
  | ComputerUnpaired
  | ComputerOutdated
  | ComputerAnsweredWrong
  | ComputerAnswerTooLarge;

/** What a computer said it runs. */
interface Runs {
  readonly version?: string;
  readonly platform?: string;
}

/**
 * The computers this one reaches, and the session it keeps on each: the one
 * owner of `computers.json`, read once as it is built and held in memory. A
 * computer is added by pairing with it as Matter's phone app does, as a
 * device named "Matter on <this computer>", then asking who it is; this
 * computer speaks to it as that device, with its cookie and the origin it
 * paired at, as a browser does. Before a socket's ticket it asks who
 * answers there, and sends nothing more to another computer than the one
 * added. Removing forgets the session here only. A session is never sent
 * to a page, nor put in the view or a failure's words. While the file can't be
 * read, no computer is listed, reached or added, and the file is left as it
 * is.
 */
export class Computers extends Context.Service<
  Computers,
  {
    /** The computers now, for Settings → Connections. */
    readonly view: Effect.Effect<ComputersView>;
    /** The computers now, refused while their record can't be read. */
    readonly listed: Effect.Effect<readonly ReachedComputer[], ComputersUnreadable>;
    /** Each computer now with where it stands, each asked who it is once,
     * all at once, as a ticket asks it, and what it said it runs: none waits
     * past `ANSWER_WITHIN` for each thing it is asked, nor one whose last
     * ticket failed past `AWAY_ANSWER_WITHIN` to say who it is. One on another
     * release is asked too what a press of its Update would meet. */
    readonly standings: Effect.Effect<
      readonly {
        readonly computer: ReachedComputer;
        readonly standing: Standing;
        readonly runs?: Runs;
      }[],
      ComputersUnreadable
    >;
    /** Whether computer `id`, asked now, says it goes by another name than
     * `name`, failing as it does where it doesn't say; one off isn't asked. */
    readonly leftName: (id: string, name: string) => Effect.Effect<boolean, BehindFailure>;
    /** Hears the view each time a computer is added or removed. */
    readonly heard: Listeners<ComputersView>["heard"];
    /** Adds the computer whose pairing link `link` is, showing `code` on its
     * card: answered once the person says yes there and it says who it is.
     * From the sheet shown for agent's ask `ask`, it settles that ask once
     * added, and a refusal's code is kept for its end. With `pairs`, it is
     * that computer's Pair again: a link of any other computer is refused,
     * saying whose it is, and nothing changes. With `expects`, an add-back,
     * the link must be that computer's alone, as a row's is, added already
     * or not. */
    readonly add: (
      link: string,
      code: string,
      ask: string | null,
      pairs?: string | null,
      expects?: Expected,
    ) => Effect.Effect<ReachedComputer, AddFailure>;
    /** Adds the computer at `origin`, named `name` on the person's Tailscale
     * network, with no link: it asks, showing `code` on its card there
     * (Allow), and is answered once the person says yes there and it says
     * who it is, as `add` is. One added already is refused. */
    readonly knock: (
      origin: string,
      name: string,
      code: string,
      ask: string | null,
      expects?: Expected,
    ) => Effect.Effect<ReachedComputer, AddFailure>;
    /** Lets computer `id`, added here, open this one, at the person's press
     * on its card's switch: once it says it is still `id` and runs this
     * Matter, it is handed a one-use link of this computer's over the session
     * kept there (`COMPUTER_ADD_BACK_PATH`), which lets in a post naming `id`
     * alone, and it adds this one with it. Answered once it has. No page,
     * log, tool or agent sees the link. */
    readonly letIn: (
      id: string,
    ) => Effect.Effect<
      void,
      | TicketFailure
      | ComputerLetInFailed
      | DevicesUnreadable
      | TailnetFailure
      | TailscaleFunnelOn
      | TailscaleTaken
    >;
    /** `window` is asked to show Add a computer for `ask`, in place of any
     * ask before, which ends `replaced`. Its connection's end ends it `gone`. */
    readonly askAdd: (window: Connection["Service"], ask: AddAsk) => Effect.Effect<void>;
    /** Ask `id`'s call ended: nothing settles it any more. */
    readonly retireAsk: (id: string) => Effect.Effect<void>;
    /** A page of `connection` shows Add a computer, for `ask` or its own: no
     * window reaches an agent until it closes (`Devices.sheet`, `ADD_SHEET`). */
    readonly sheetShown: (
      connection: Connection["Service"],
      ask: string | null,
    ) => Effect.Effect<void>;
    /** That sheet closed: its ask ends `closed`. */
    readonly sheetClosed: (
      connection: Connection["Service"],
      ask: string | null,
    ) => Effect.Effect<void>;
    /** The page didn't show a sheet for `ask`, as `why` says. */
    readonly sheetDeclined: (ask: string, why: "away" | "busy") => Effect.Effect<void>;
    /** Forgets computer `id`'s session here. */
    /** Forgets computer `id`, its helpers stopped first and this computer's
     * pairing there ended (`unpairThere`), if it answers in time: which it
     * did. */
    readonly remove: (
      id: string,
    ) => Effect.Effect<Removed, ComputerNotAdded | ComputersUnreadable | Unsaved>;
    /** Turns computer `id` on or off here, kept in its record: one that is
     * off is asked nothing, not its ticket, not which side is older, not its
     * update, not who it is for an agent's read, and stays paired. */
    readonly turn: (
      id: string,
      on: boolean,
    ) => Effect.Effect<void, ComputerNotAdded | ComputersUnreadable | Unsaved>;
    /** A socket's way into computer `id`, once it says it is still `id`
     * and runs this one's release (`COMPUTER_OUTDATED` otherwise). */
    readonly ticket: (id: string) => Effect.Effect<ComputerTicket, TicketFailure>;
    /** Which side of this computer and `id` is older, and what a press of
     * its Update would meet there: none when both run the same Matter. */
    readonly behind: (id: string) => Effect.Effect<Behind | null, BehindFailure>;
    /** Computer `id` told a page's connection to it that it goes by another
     * name: asked who it is, the name it says is kept now, as a ticket keeps
     * it. One not asked, or not kept, waits for the next ticket, said in the log. */
    readonly named: (id: string) => Effect.Effect<void>;
    /** Matter's window gave up its connection to computer `id`: its checks
     * went unanswered, or it closed, with `underWay` requests on their way.
     * Said in the log, by the name it holds, and its next ticket bought
     * says it is back. */
    readonly lost: (
      id: string,
      why: "unanswered" | "closed",
      underWay: number,
    ) => Effect.Effect<void>;
    /** What a press of computer `id` to release `to` would meet there (`PressFor`). */
    readonly pressFor: (id: string, to: string) => Effect.Effect<PressFor, BehindFailure>;
    /** Asks computer `id`, while it runs release `from`, to restart into
     * `to`, this one's release or the one ready here to restart into, once
     * its own check has it ready: answered once it says whether it
     * restarts, or `UPDATING_MS` passes. Nothing is asked when `to` is
     * neither (`changed`). */
    readonly update: (
      id: string,
      from: string,
      to: string,
    ) => Effect.Effect<UpdateOutcome, BehindFailure>;
    /** `request`, a `GET` or `HEAD` at `asked` of what computer `id` serves,
     * asked of it as this computer's device and streamed back, the origins
     * its headers name made this page's (`asThisPage`): a plain 404 for a
     * computer not added, a 405 for another method, a 502 for one that
     * doesn't answer, or one that is off, asked nothing. */
    readonly forward: (id: string, request: Request, asked: Asked) => Promise<Response>;
    /** One connection to `port` of computer `id`'s own loopback, as this
     * computer's device there (`COMPUTER_LOOPBACK_PATH`), for a window of
     * quark `installation` there when given: none for a computer not added,
     * off, or outside the person's own network. */
    readonly loopback: (id: string, port: number, installation?: string) => WebSocket | undefined;
    /** Hears a computer's ID as this one learns it is away: the window's
     * connection to it ended (`lost`), or its ticket was refused. */
    readonly wentAway: Listeners<string>["heard"];
    /** Hears a computer's ID when it connects or returns after being away. */
    readonly cameBack: Listeners<string>["heard"];
    /** Sends a bounded HTTP request to paired computer `id` using its kept
     * session, without requiring `sameMatter`. */
    readonly peerExchange: (
      id: string,
      request: PeerExchange,
    ) => Effect.Effect<PeerExchangeOutcome>;
    /** Whether paired computer `id` currently answers `GET /computer` as that
     * same computer (regardless of Matter release). Used to tell an older
     * Matter lacking a route (bare 404) from an unreachable gateway. */
    readonly isReachableMatter: (id: string) => Effect.Effect<boolean>;
    /** The ID computer `id` knows this one by (its device's there), as it
     * said it, asked when it never has; refused as an ask of it is where it
     * can't say now. */
    readonly knownAs: (id: string) => Effect.Effect<string, AgentAskFailure | ComputersUnreadable>;
    /** Whether computer `id` runs another Matter, as it last said it within
     * the minute, else as it says now; one that said nothing is not. */
    readonly outdated: (id: string) => Effect.Effect<boolean>;
    /** How many helpers this computer's agents have open on each computer,
     * by its ID, which Remove says. */
    readonly helpersOpen: (open: Readonly<Record<string, number>>) => Effect.Effect<void>;
    /** What hears of a removal, before it (`stop`), and of a turn off or
     * on, after it: the agent, for the helpers there. */
    readonly onLeaving: (
      hook: (id: string, change: ComputerChange) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    /** One call of a tool on computer `id`, for this computer's agent
     * (`COMPUTER_TOOL_PATH`), answered within `within`. */
    readonly tool: (
      id: string,
      call: ComputerToolCall,
      within: Duration.Duration,
    ) => Effect.Effect<ComputerToolAnswer, AgentAskFailure>;
    /** One follow of the helpers this computer started on computer `id`
     * (`COMPUTER_HELPERS_PATH`): held there up to its `waitMs`, then answered. */
    readonly follow: (
      id: string,
      truth: Omit<ComputerHelpersAsked, "build">,
    ) => Effect.Effect<ComputerHelpersAnswer, AgentAskFailure>;
  }
>()("@matter/Computers") {
  /** Asking each computer at `reach` of its origin. */
  static readonly layerWith = (reach: Reach) =>
    Layer.effect(
      Computers,
      Effect.gen(function* () {
        const files = yield* HomeFiles;
        const self = yield* ThisComputer;
        const devices = yield* Devices;
        const updates = yield* Updates;
        const here = updates.release;
        const { value, refused } = yield* openComputers;
        const held = yield* Ref.make<readonly ReachedRecord[]>(value.computers);
        const changed = listeners<ComputersView>();
        const awayTo = listeners<string>();
        const backTo = listeners<string>();
        /** What each computer last said it runs, by its ID: this Matter or another. */
        const alike = new Map<string, { readonly same: boolean; readonly at: number }>();
        /** The ID each computer knows this one by (its device's there), as it said. */
        const knownAs = new Map<string, string>();
        /** This computer's agents' helpers open on each, as the agent says. */
        const helpers = yield* Ref.make<Readonly<Record<string, number>>>({});
        /** What the helpers there hear first of a removal or a turn. */
        const leaving = yield* Ref.make<
          (id: string, change: ComputerChange) => Effect.Effect<void>
        >(() => Effect.void);
        // One change at a time, each finished once begun; quit waits for it.
        const lane = yield* Semaphore.make(1);
        // What is told the helpers there without waiting for their answer.
        const scope = yield* Effect.scope;
        yield* Effect.addFinalizer(() => lane.withPermit(Effect.void));
        const changes = <A, E>(work: Effect.Effect<A, E>) =>
          lane.withPermit(work).pipe(Effect.uninterruptible);
        const write = (computers: readonly ReachedRecord[]) =>
          Effect.provideService(writeComputers(computers), HomeFiles, files);

        const shown = ({ id, name, icon, origin, off }: ReachedRecord): ReachedComputer => ({
          id,
          name,
          ...(icon ? { icon } : {}),
          origin,
          ...(off ? { off } : {}),
        });
        const records = Option.isSome(refused) ? Effect.fail(refused.value) : Ref.get(held);
        const listed = Effect.map(records, (all) => all.map(shown));
        const view = Effect.match(listed, {
          onFailure: (unreadable): ComputersView => ({ ok: false, problem: problemOf(unreadable) }),
          onSuccess: (computers): ComputersView => {
            const counted = Ref.getUnsafe(helpers);
            return {
              ok: true,
              computers,
              ...(Object.keys(counted).length ? { helpers: counted } : {}),
            };
          },
        });
        const tellChanged = Effect.flatMap(view, changed.tell);

        /** Whether each computer's last ticket was bought, by its ID. */
        const boughtLast = new Map<string, boolean>();
        /** Logs computer `id`, `name`, going away or coming back: only on a
         * change, and going away at its first try since this start too. */
        const boughtNow = (id: string, name: string, failed?: string) =>
          Effect.suspend(() => {
            const was = boughtLast.get(id);
            boughtLast.set(id, failed === undefined);
            if (failed !== undefined) awayTo.tellNow(id);
            if (failed === undefined) {
              if (was !== true) backTo.tellNow(id);
              return was === false ? Effect.log(`${name} is back`) : Effect.void;
            }
            return was === false ? Effect.void : Effect.log(`${name} went away: ${failed}`);
          });

        const ticketOf = Effect.fn("Computers.ticket")(function* (id: string) {
          const { origin, session, name: kept } = yield* askable(id);
          /** The step under way, which its failure names. */
          let step = "buying a ticket";
          /** Its name, which its failures and the log say: the one it said, once it says one. */
          let name = kept;
          return yield* Effect.gen(function* () {
            // One round trip when the peer returns who it is alongside the ticket;
            // an older Matter that answers `{ ticket }` alone falls back to `GET /computer`.
            const { ticket, computer } = yield* peerRead(
              { origin, session, name },
              COMPUTER_TICKET_PATH,
              decodeTicket,
              "POST",
            );
            step = "asking who it is";
            const said = computer ?? (yield* whoIs(origin, session, name));
            // Nothing opens a socket or caches identity where another computer answers.
            if (said.id !== id) return yield* new ComputerNotTheSame({ computer: name });
            yield* rememberSaid(id, session, said);
            name = said.name;
            if (!sameMatter(said)) return yield* new ComputerOutdated({ computer: name });
            // Its person gave it another name: its row, menus and lines here take it.
            // A name not kept here is only a name: the socket goes on all the same.
            yield* namedNow(yield* recordOf(id), said);
            const door = new URL("/", reach(origin));
            door.protocol = door.protocol === "https:" ? "wss:" : "ws:";
            return { door: door.href, ticket };
          }).pipe(
            Effect.tap(() => boughtNow(id, name)),
            // Not over Tailscale, it says nothing of it.
            Effect.tap(() =>
              loopbackHost(new URL(origin).hostname) ? Effect.void : devices.tailscaleAnswered,
            ),
            Effect.tapError((failure) => boughtNow(id, name, `${step} failed, ${failure.code}`)),
          );
        });

        /** This computer's pairing there, ended within `UNPAIR_THERE`, once:
         * by one request (`COMPUTER_UNPAIR_PATH`), which that computer
         * answers 204 once done. A Matter from before it answers the plain
         * 404, and is asked as a device ends its own instead (`bySocket`). */
        const unpairThere = (id: string) =>
          Effect.gen(function* () {
            const { off, origin, session, name } = yield* recordOf(id);
            // Off is off: nothing is asked of it, this neither.
            if (off) return "notAsked" as const;
            const answer = yield* exchange(
              at(origin, { pathname: COMPUTER_UNPAIR_PATH, search: "" }, session),
              "POST",
              notReached(name),
            );
            if (saysNotPaired(answer.headers)) return "already" as const;
            if (answer.status === 204) return "unpaired" as const;
            return answer.status === 404 ? yield* bySocket(id) : ("unconfirmed" as const);
          }).pipe(
            Effect.timeoutOption(UNPAIR_THERE),
            Effect.map((said) => Option.getOrElse(said, () => "unconfirmed" as const)),
            // Its own not-paired answer: it had ended this one's pairing already.
            Effect.catchTag("COMPUTER_UNPAIRED", () => Effect.succeed("already" as const)),
            Effect.orElseSucceed(() => "unconfirmed" as const),
          );
        /** This computer's pairing there, ended as a device ends its own: one
         * socket bought as a page buys it, and that device's own Unpair
         * (`matter.devices.unpair` of `matter.devices.here`). Whether that
         * computer said it is done: it ends the socket with the unpaired close. */
        const bySocket = (id: string) =>
          Effect.gen(function* () {
            const { door, ticket } = yield* ticketOf(id);
            const held = holdSocket(`${door}?ticket=${ticket}&renderer=${__MATTER_BUILD__}`);
            return yield* Effect.tryPromise({
              try: async () => {
                const client = doorClient(held, async () => undefined);
                const { reads } = await client.snapshot;
                const here = reads["matter.devices.here"];
                if (typeof here !== "string") return "unconfirmed" as const;
                // Its connection hears its unpairing before any answer.
                void client.call("matter.devices.unpair", [here]).catch(() => undefined);
                return (await client.closed).code === UNPAIRED_CLOSE
                  ? ("unpaired" as const)
                  : ("unconfirmed" as const);
              },
              catch: () => new ComputerUnreachable({ computer: id }),
            }).pipe(Effect.ensuring(Effect.sync(() => held.socket.close())));
          });

        /** `asked` at `origin`, as the device of `session` asks it there:
         * joined to where the origin is reached, so no path changes whom it
         * is asked of (`//elsewhere/x` stays a path there). */
        const at = (origin: string, { pathname, search }: Asked, session?: string): Target => ({
          url: Object.assign(new URL(reach(origin)), { pathname, search }),
          host: new URL(origin).host,
          headers: {
            origin,
            ...(session ? { cookie: `${sessionCookieName(portOf(origin))}=${session}` } : {}),
          },
        });

        /** One read of `pathname` there as its device, within `ANSWER_WITHIN`:
         * unpaired only on its own word, unreachable at a gateway's answer,
         * wrong unless a 200 `decode` reads. */
        const peerRead = <A>(
          { origin, session, name: computer }: Pick<ReachedRecord, "origin" | "session" | "name">,
          pathname: string,
          decode: (text: string) => Option.Option<A>,
          method: "GET" | "POST" = "GET",
        ) =>
          Effect.gen(function* () {
            const target = at(origin, { pathname, search: "" }, session);
            const answer = yield* exchange(target, method, notReached(computer)).pipe(
              inTime(computer),
            );
            if (saysNotPaired(answer.headers)) return yield* new ComputerUnpaired({ computer });
            if (GATEWAY.has(answer.status)) return yield* new ComputerUnreachable({ computer });
            const read = answer.status === 200 ? decode(answer.body.toString()) : Option.none();
            if (Option.isNone(read)) return yield* new ComputerAnsweredWrong({ computer });
            return read.value;
          });

        /** Drops cached peer identity/version state for `id`. */
        const forgetSaid = (id: string) => {
          alike.delete(id);
          knownAs.delete(id);
        };

        /** Records what `said` reported of its Matter version and device ID,
         * only when `said.id` matches `expectedId` and that pairing's session is
         * still current (so a rejected or replaced peer never poisons cache). */
        const rememberSaid = (expectedId: string, session: string, said: Said) =>
          Effect.gen(function* () {
            if (said.id !== expectedId) return;
            const current = (yield* Ref.get(held)).find((each) => each.id === expectedId);
            if (!current || current.session !== session) return;
            // Kept: an agent's ask of it is refused while it runs another Matter.
            alike.set(expectedId, { same: sameMatter(said), at: yield* Clock.currentTimeMillis });
            // And the ID it knows this computer by, which its conversations take.
            if (said.you !== undefined) knownAs.set(expectedId, said.you);
          });

        /** Marks `expectedId` as outdated only while `session` is still its current pairing. */
        const markOutdated = (expectedId: string, session: string) =>
          Effect.gen(function* () {
            const current = (yield* Ref.get(held)).find((each) => each.id === expectedId);
            if (!current || current.session !== session) return;
            alike.set(expectedId, { same: false, at: yield* Clock.currentTimeMillis });
          });

        /** Who answers at `origin` to the device of `session`. When `expectedId`
         * is given, records the reply only if it matches that ID and pairing. */
        const whoIs = (origin: string, session: string, computer: string, expectedId?: string) =>
          // Restarting for an update, a gateway's answer, or a 404 that
          // isn't its word (what stands in front of a Matter quitting,
          // starting or gone): unreachable, tried again on the asker's own pace.
          peerRead({ origin, session, name: computer }, COMPUTER_PATH, decodeSaid).pipe(
            Effect.tap((said) =>
              expectedId === undefined ? Effect.void : rememberSaid(expectedId, session, said),
            ),
          );

        /** The release `said` runs, when it says it runs one. */
        const releaseOf = (said: Said) => (said.release === true ? said.version : undefined);
        /** Whether a socket opens between this Matter and the one that says
         * `said`: two releases when they are the same one; otherwise, where a
         * development run is one of them, by their build, as the door decides. */
        const sameMatter = (said: Said) => {
          const there = releaseOf(said);
          return here !== undefined && there !== undefined
            ? there === here
            : said.build === __MATTER_BUILD__;
        };

        /** What a press on `record`'s row would meet there, for this release:
         * asked only of a computer that says its release (`behindOf`), whose
         * Matter has this route, so a 404 is never an older Matter's. */
        const pressAt = (record: ReachedRecord, to: string) =>
          Effect.gen(function* () {
            // It said its release (`behindOf`), which came with this route: a 404
            // here is a gateway's in front of it, never an older Matter's.
            return pressOf(yield* peerRead(record, COMPUTER_UPDATE_PATH, decodeUpdatesSaid), to);
          });

        /** Which side of this computer and `record`, which says `said`, is older. */
        const behindOf = (record: ReachedRecord, said: Said) =>
          Effect.gen(function* () {
            // A development run on either side: versions don't order.
            if (here === undefined || (said.version !== undefined && said.release !== true))
              return { older: "neither" } as const;
            // A Matter from before a version was said is older than any that says one.
            const there = releaseOf(said);
            if (there === undefined)
              return { older: "there", here, there, press: { kind: "tooOld" } } as const;
            const order = compareVersions(there, here);
            if (order === 0) return { older: "neither" } as const;
            if (order > 0) return { older: "here", here, there } as const;
            return { older: "there", here, there, press: yield* pressAt(record, here) } as const;
          });

        /** Where this computer stands with `record` now, by who answers at
         * its address, as Settings → Connections would say it once connected,
         * a failure by the one table every place reads (`standingOfFailure`).
         * One on another release says which side is older, or stands
         * outdated without it where that can't be read. */
        const standingOf = (record: ReachedRecord) =>
          Effect.gen(function* () {
            const away = boughtLast.get(record.id) === false;
            const said = yield* whoIs(record.origin, record.session, record.name, record.id).pipe(
              inTime(record.name, away ? AWAY_ANSWER_WITHIN : ANSWER_WITHIN),
            );
            const runs = {
              ...(said.version !== undefined ? { version: said.version } : {}),
              ...(said.platform !== undefined ? { platform: said.platform } : {}),
            };
            if (said.id !== record.id) return { standing: { kind: "another" } as Standing };
            // Its person gave it another name: kept, as its page shows it, so
            // an agent's call by the name on screen finds it.
            yield* namedNow(record, said);
            const { name } = said;
            if (sameMatter(said))
              return { standing: { kind: "connected" } as Standing, runs, name };
            // Which side is older, unread where that can't be told; its own
            // word that it no longer lets this one in is said as such.
            const behind = yield* behindOf(record, said).pipe(
              Effect.map(Option.some),
              Effect.catchIf(
                (failure) => failure._tag !== "COMPUTER_UNPAIRED",
                () => Effect.succeed(Option.none()),
              ),
            );
            return {
              standing: {
                kind: "outdated",
                ...(Option.isSome(behind) ? { behind: behind.value } : {}),
              } as Standing,
              runs,
              name,
            };
          }).pipe(
            Effect.catch((failure) =>
              Effect.succeed({ standing: standingOfFailure(failure._tag) }),
            ),
          );

        const askedAdd = yield* Ref.make<AskedAdd | undefined>(undefined);
        /** Takes ask `id` out, if it is the one asked now. */
        const takeAsk = (id: string | null) =>
          Ref.modify(askedAdd, (ask): [AskedAdd | undefined, AskedAdd | undefined] =>
            id !== null && ask?.id === id ? [ask, undefined] : [undefined, ask],
          );
        /** Ends ask `id`, if it is the one asked now, as `end` says. */
        const endAsk = (id: string | null, end: (ask: AskedAdd) => AddEnd) =>
          Effect.flatMap(takeAsk(id), (ended) =>
            ended ? Deferred.succeed(ended.ends, end(ended)) : Effect.void,
          );
        const ended =
          (why: "closed" | "gone") =>
          ({ failed }: AskedAdd): AddEnd => ({ ended: why, ...(failed ? { failed } : {}) });

        /** What `add` did: `computer` added, or connected as it was (`already`). */
        type Added = { readonly computer: ReachedComputer; readonly already: boolean };
        const add = Effect.fn("Computers.add")(function* (
          link: string,
          code: string,
          pairs: string | null,
          expects?: Expected,
        ) {
          if (Option.isSome(refused)) return yield* refused.value;
          const given = linkOf(link);
          if (!given) return yield* new ComputerLinkUnreadable();
          const { origin, token } = given;
          const host = new URL(origin).hostname;
          // Only a computer in the person's own network, read before anything
          // is asked: what it resolves to is checked where it is connected to.
          if (hostKind(host.replace(/^\[|\]$/g, "")) === "outside")
            return yield* new ComputerLinkOutside();
          if (devices.isLink(token)) return yield* new ComputerIsThisOne();
          const all = yield* Ref.get(held);
          const before = all.find((each) => each.origin === origin);
          // Pair again on a row: its computer's link alone, the one at its
          // address whoever answers there now, or its own at a new address.
          const row = pairs === null ? undefined : all.find((each) => each.id === pairs);
          if (pairs !== null && !row) return yield* new ComputerNotAdded();
          if (row && before && before !== row)
            return yield* new ComputerLinkOfAnother({ computer: before.name, row: row.name });
          // Added already: its kept session still lets this one in, so it is
          // connected again, its row as it was, told anew so its reach starts
          // afresh (whatever its row read meanwhile), and the link stays
          // unused. A link pairs it again only once what answers there no
          // longer lets this one in, or is another computer, and then
          // replaces that row, whatever computer now answers at the address
          // (a Matter started again from a new home is another computer,
          // and the old one is gone). One that can't be asked stays added,
          // unless its address is outside the person's own network now,
          // which refuses the link; one off here is asked nothing, and
          // stays added.
          if (before?.off) return yield* new ComputerAlreadyAdded({ computer: before.name });
          if (before) {
            const kept = yield* whoIs(before.origin, before.session, before.name, before.id).pipe(
              Effect.map((said) =>
                said.id === before.id ? ("good" as const) : ("ended" as const),
              ),
              Effect.catchTag("COMPUTER_UNPAIRED", () => Effect.succeed("ended" as const)),
              // Its address outside the person's own network now: so is the link.
              Effect.catchTag("COMPUTER_OUTSIDE_NETWORK", () =>
                Effect.fail(new ComputerLinkOutside()),
              ),
              Effect.catchIf(
                (failure) => failure._tag !== "COMPUTER_LINK_OUTSIDE",
                () => Effect.succeed("unasked" as const),
              ),
            );
            if (kept === "good") {
              if (expects && before.id !== expects.id)
                return yield* new ComputerLinkOfAnother({
                  computer: before.name,
                  row: expects.name,
                });
              yield* tellChanged;
              return { computer: shown(before), already: true } satisfies Added;
            }
            if (kept === "unasked")
              return yield* new ComputerAlreadyAdded({ computer: before.name });
          }
          // As Matter's phone app posts, with a name of its own: answered once the
          // person answers its card there. Given up, its ask there ends.
          // Bounded as a knock is: the card there waits two minutes.
          return yield* pairedAt(
            origin,
            host,
            { token, code },
            before,
            row,
            (status) => (status === 403 ? new ComputerLinkRefused() : undefined),
            row ?? expects,
          ).pipe(
            Effect.timeoutOrElse({
              duration: KNOCK_WITHIN,
              orElse: () => Effect.fail(new ComputerUnreachable({ computer: host })),
            }),
          );
        });

        /** The computer at `origin` (`host`, as failures name it), paired
         * with by `asked` posted to its pairing path, with this computer's
         * name and ID: refused as `refusal` reads its status, else who it
         * is asked and kept, in place of `before` or `row` where pairing
         * again. */
        const pairedAt = (
          origin: string,
          host: string,
          asked: Readonly<Record<string, string>>,
          before: ReachedRecord | undefined,
          row: ReachedRecord | undefined,
          refusal: (status: number) => AddFailure | undefined,
          expected?: Expected,
        ) =>
          Effect.gen(function* () {
            const paired = yield* exchange(
              at(origin, { pathname: PAIR_PATH, search: "" }),
              "POST",
              (outside) =>
                outside ? new ComputerLinkOutside() : new ComputerUnreachable({ computer: host }),
              {
                type: "application/x-www-form-urlencoded",
                text: new URLSearchParams({
                  ...asked,
                  name: deviceNameOf((yield* self.now).name),
                  computer: (yield* self.now).id,
                }).toString(),
              },
            );
            const turnedDown = refusal(paired.status);
            if (turnedDown) return yield* turnedDown;
            const session =
              paired.status === 204
                ? cookieOf(paired.headers, sessionCookieName(portOf(origin)))
                : undefined;
            if (!session) return yield* new ComputerAnsweredWrong({ computer: host });
            const said = yield* whoIs(origin, session, host).pipe(
              // Just paired, it can't have ended this one yet: not Matter.
              Effect.catchTag("COMPUTER_UNPAIRED", () =>
                Effect.fail(new ComputerAnsweredWrong({ computer: host })),
              ),
            );
            // Its own Remote access lists this pairing until the person ends it there.
            if (said.id === (yield* self.now).id) return yield* new ComputerIsThisOne();
            // A row's link, or an add-back's, is its computer's alone: nothing
            // is kept of another (a row paired again at its own address takes
            // whatever answers there now).
            if (expected && !(row && before) && said.id !== expected.id)
              return yield* new ComputerLinkOfAnother({ computer: said.name, row: expected.name });
            const icon = iconOf(said);
            const record = yield* Schema.decodeUnknownEffect(reachedSchema)({
              id: said.id,
              name: said.name,
              ...(icon ? { icon } : {}),
              origin,
              session,
            }).pipe(Effect.mapError(() => new ComputerAnsweredWrong({ computer: host })));
            yield* changes(
              Effect.gen(function* () {
                // Asked for by a session let out since: nothing is kept.
                if (expected?.still && !(yield* expected.still))
                  return yield* new ComputerLinkRefused();
                const all = yield* Ref.get(held);
                const ended = all.find((each) => each.id === (before ?? row)?.id);
                const same = all.find((each) => each.id === record.id && each !== ended);
                if (same?.off) return yield* new ComputerAlreadyAdded({ computer: same.name });
                // Paired again, or the same computer reached at a new origin
                // (e.g. a renamed Tailscale host): replace its row without
                // leaving duplicate IDs in computers.json.
                const next =
                  ended && same
                    ? all.flatMap((each) =>
                        each === ended ? [record] : each === same ? [] : [each],
                      )
                    : ended
                      ? all.map((each) => (each === ended ? record : each))
                      : same
                        ? all.map((each) => (each === same ? record : each))
                        : [...all, record];
                yield* write(next);
                yield* Ref.set(held, next);
                if (ended) forgetSaid(ended.id);
                if (same) forgetSaid(same.id);
                forgetSaid(record.id);
                yield* rememberSaid(record.id, record.session, said);
              }),
            );
            yield* tellChanged;
            return { computer: shown(record), already: false } satisfies Added;
          });

        const knock = Effect.fn("Computers.knock")(function* (
          origin: string,
          name: string,
          code: string,
          expects?: Expected,
        ) {
          if (Option.isSome(refused)) return yield* refused.value;
          const before = (yield* Ref.get(held)).find((each) => each.origin === origin);
          if (before) return yield* new ComputerAlreadyAdded({ computer: before.name });
          return yield* pairedAt(
            origin,
            name,
            { code },
            undefined,
            undefined,
            (status) =>
              status === 403
                ? new ComputerKnockRefused({ computer: name })
                : status === 408
                  ? new ComputerKnockUnanswered({ computer: name })
                  : status === 409
                    ? new ComputerKnockBusy({ computer: name })
                    : status === 429
                      ? new ComputerKnockWaits({ computer: name })
                      : undefined,
            // A card's knock: another computer answering at its address now
            // is refused, and nothing of it kept.
            expects,
          ).pipe(
            Effect.catchTag("COMPUTER_LINK_OF_ANOTHER", () =>
              Effect.fail(new ComputerNotTheSame({ computer: expects?.name ?? name })),
            ),
            // Its card there waits two minutes: past that, nothing came back.
            Effect.timeoutOrElse({
              duration: KNOCK_WITHIN,
              orElse: () => Effect.fail(new ComputerKnockUnanswered({ computer: name })),
            }),
          );
        });

        /** The name and icon `record`'s computer said it goes by, kept where
         * either is another: one not kept is only a name, and nothing it was
         * asked for fails. An icon it doesn't say leaves the one kept. */
        const namedNow = (record: ReachedRecord, said: Said) => {
          const icon = iconOf(said) ?? record.icon;
          return said.name === record.name && icon === record.icon
            ? Effect.void
            : renamed(record.id, said.name, icon).pipe(
                Effect.catch((failure) =>
                  Effect.logWarning(`A computer's new name wasn't kept: ${failure.message}`),
                ),
              );
        };

        /** The name and icon computer `id` now says it goes by, kept here and told. */
        const renamed = (id: string, name: string, icon: ComputerIcon | undefined) =>
          Effect.gen(function* () {
            yield* changes(
              Effect.gen(function* () {
                const all = yield* Ref.get(held);
                const next = all.map((each) =>
                  each.id === id ? { ...each, name, ...(icon ? { icon } : {}) } : each,
                );
                yield* write(next);
                yield* Ref.set(held, next);
              }),
            );
            yield* tellChanged;
          });

        const recordOf = (id: string) =>
          Effect.flatMap(Ref.get(held), (all) => {
            const found = all.find((each) => each.id === id);
            return found ? Effect.succeed(found) : Effect.fail(new ComputerNotAdded());
          });
        /** Computer `id`'s record, to ask it something: refused while it is off. */
        const askable = (id: string) =>
          Effect.flatMap(recordOf(id), (record) =>
            record.off
              ? Effect.fail(new ComputerOff({ computer: record.name }))
              : Effect.succeed(record),
          );

        /**
         * `text`, a body with this build, posted to `path` of computer `id` as its
         * device, within `within`: decoded by `decode` on 200, read as the
         * contract says each other status (`computer-agents.ts`). A request
         * whose connection never opened, or that heard 503 while that
         * computer restarts, did nothing there; one cut or unanswered once it
         * opened may have. Only a `repeatable` one goes again (`posted`).
         */
        /** Whether computer `id` runs this Matter, as it last said: asked
         * when never said, and again a minute after it said another. */
        const runsThisMatter = (id: string, record: ReachedRecord) =>
          Effect.gen(function* () {
            const known = alike.get(id);
            const now = yield* Clock.currentTimeMillis;
            if (known && (known.same || now - known.at < ALIKE_FRESH_MS)) return known.same;
            const said = yield* whoIs(record.origin, record.session, record.name, record.id);
            if (said.id !== id) return yield* new ComputerNotTheSame({ computer: record.name });
            return sameMatter(said);
          });
        const agentAsk = <A>(
          id: string,
          path: string,
          text: string,
          within: Duration.Duration,
          decode: (text: string) => Option.Option<A>,
          repeatable: boolean,
        ) =>
          Effect.gen(function* () {
            const record = yield* askable(id);
            const { origin, session, name } = record;
            // One on another Matter has no such route, or another: never asked.
            if (!(yield* runsThisMatter(id, record)))
              return yield* new ComputerOutdated({ computer: name });
            const reached = { opened: false };
            const answered = yield* posted(
              at(origin, { pathname: path, search: "" }, session),
              text,
              reached,
              repeatable,
            ).pipe(
              Effect.timeoutOrElse({
                duration: within,
                orElse: () => Effect.fail({ outside: false, tooLarge: false }),
              }),
              Effect.mapError(({ outside, tooLarge }) =>
                tooLarge
                  ? new ComputerAnswerTooLarge({ computer: name })
                  : outside
                    ? new ComputerOutsideNetwork({ computer: name })
                    : reached.opened
                      ? new ComputerDidntAnswer({ computer: name })
                      : new ComputerUnreachable({ computer: name }),
              ),
            );
            // Unpaired only on that Matter's own word; what a gateway answers
            // in its place (a bare 404, a 502, a 503 while it restarts or
            // its Remote access is off, a 504) is away, tried again.
            if (saysNotPaired(answered.headers))
              return yield* new ComputerUnpaired({ computer: name });
            if (GATEWAY.has(answered.status))
              return yield* new ComputerUnreachable({ computer: name });
            switch (answered.status) {
              case 200: {
                const answer = decode(answered.body.toString());
                if (Option.isSome(answer)) return answer.value;
                return yield* new ComputerAnsweredWrong({ computer: name });
              }
              case 409:
                yield* markOutdated(id, session);
                return yield* new ComputerOutdated({ computer: name });
              case 400: {
                // A request it can't read, as one on another build may answer:
                // asked who it is now, it needs an update where it runs another.
                const said = yield* whoIs(origin, session, name, id).pipe(Effect.option);
                if (Option.isSome(said) && said.value.id === id && !sameMatter(said.value)) {
                  return yield* new ComputerOutdated({ computer: name });
                }
                return yield* new ComputerAnsweredWrong({ computer: name });
              }
              default:
                return yield* new ComputerAnsweredWrong({ computer: name });
            }
          });

        const letIn = Effect.fn("Computers.letIn")(function* (id: string) {
          return yield* Effect.scoped(letInOnce(id));
        });
        const letInOnce = (id: string) =>
          Effect.gen(function* () {
            const record = yield* askable(id);
            const { origin, session, name } = record;
            // Remote access off here: nothing can redeem the lent link.
            if (!devices.open()) return yield* new ComputerLetInFailed({ computer: name });
            // Nothing is handed to another computer than the one added, nor
            // to one on another Matter, which has no such route.
            const said = yield* whoIs(origin, session, name, id);
            if (said.id !== id) return yield* new ComputerNotTheSame({ computer: name });
            if (!sameMatter(said)) return yield* new ComputerOutdated({ computer: said.name });
            const ends = yield* Deferred.make<LinkEnd>();
            // Its own, lent for this call alone: dead however the call ends,
            // and no page's or agent's link is replaced for it.
            const link = yield* devices.lend(
              (asked) => Effect.succeed(asked.computer === id),
              ends,
            );
            const answer = yield* exchange(
              at(origin, { pathname: COMPUTER_ADD_BACK_PATH, search: "" }, session),
              "POST",
              notReached(said.name),
              { type: "application/json", text: addBackText({ link }) },
            ).pipe(
              Effect.timeoutOrElse({
                duration: LET_IN_WITHIN,
                orElse: () => Effect.fail(new ComputerLetInFailed({ computer: said.name })),
              }),
            );
            if (saysNotPaired(answer.headers))
              return yield* new ComputerUnpaired({ computer: said.name });
            if (GATEWAY.has(answer.status))
              return yield* new ComputerUnreachable({ computer: said.name });
            // Added there by this link, or already paired here with a valid
            // session (in which case the peer returned 204 without spending the link).
            const redeemed =
              (yield* Deferred.isDone(ends)) && "paired" in (yield* Deferred.await(ends));
            const alreadyPaired =
              !redeemed &&
              answer.status === 204 &&
              (yield* devices.view.pipe(
                Effect.map((now) => now.ok && now.devices.some((d) => d.computer === id)),
              ));
            if (answer.status !== 204 || (!redeemed && !alreadyPaired))
              return yield* new ComputerLetInFailed({ computer: said.name });
          });

        /** `adding`, from the sheet shown for agent's ask `ask`: it settles
         * that ask once added, and a refusal's code is kept for its end. */
        const settles = (ask: string | null, adding: Effect.Effect<Added, AddFailure>) =>
          adding.pipe(
            Effect.tap(({ computer, already }) =>
              endAsk(ask, () => ({ added: computer.name, ...(already ? { already } : {}) })),
            ),
            Effect.map(({ computer }) => computer),
            Effect.tapError((refusal) =>
              Ref.update(askedAdd, (held) =>
                ask !== null && held?.id === ask ? { ...held, failed: refusal._tag } : held,
              ),
            ),
          );

        return Computers.of({
          view,
          listed,
          add: (link, code, ask, pairs = null, expects) =>
            settles(ask, add(link, code, pairs, expects)),
          knock: (origin, name, code, ask, expects) =>
            settles(ask, knock(origin, name, code, expects)),
          letIn,
          askAdd: (window, ask) =>
            Effect.uninterruptible(
              Effect.gen(function* () {
                const before = yield* Ref.getAndSet(askedAdd, ask);
                if (before) yield* Deferred.succeed(before.ends, { ended: "replaced" });
                // Never asked with nobody showing it: at once if it already ended.
                yield* Scope.addFinalizer(window.scope, endAsk(ask.id, ended("gone")));
              }),
            ),
          retireAsk: (id) => Effect.asVoid(takeAsk(id)),
          sheetShown: (connection, ask) =>
            Effect.andThen(
              devices.sheet(connection, ADD_SHEET, true),
              Effect.flatMap(Ref.get(askedAdd), (held) =>
                ask !== null && held?.id === ask
                  ? Deferred.succeed(held.shown, undefined)
                  : Effect.void,
              ),
            ),
          sheetClosed: (connection, ask) =>
            Effect.andThen(
              devices.sheet(connection, ADD_SHEET, false),
              endAsk(ask, ended("closed")),
            ),
          sheetDeclined: (ask, why) => endAsk(ask, () => ({ ended: why })),
          // One request each, to the person's own handful of computers.
          standings: Effect.flatMap(records, (all) =>
            Effect.forEach(
              all,
              (record) =>
                record.off
                  ? Effect.succeed({
                      computer: shown(record),
                      standing: { kind: "off" } as Standing,
                    })
                  : Effect.flatMap(
                      standingOf(record),
                      ({ name, ...stands }: { name?: string; standing: Standing; runs?: Runs }) =>
                        // Under the name it said, kept by now or not.
                        Effect.map(
                          Effect.orElseSucceed(recordOf(record.id), () => record),
                          (now) => ({
                            computer: { ...shown(now), ...(name === undefined ? {} : { name }) },
                            ...stands,
                          }),
                        ),
                    ),
              { concurrency: "unbounded" },
            ),
          ),
          leftName: Effect.fn("Computers.leftName")(function* (id: string, name: string) {
            const record = yield* recordOf(id);
            if (record.off) return false;
            const said = yield* whoIs(record.origin, record.session, record.name, record.id);
            if (said.id !== id) return yield* new ComputerNotTheSame({ computer: record.name });
            return said.name !== name;
          }),
          heard: changed.heard,
          remove: Effect.fn("Computers.remove")(function* (id: string) {
            if (Option.isSome(refused)) return yield* refused.value;
            yield* recordOf(id);
            const leave = yield* Ref.get(leaving);
            // Its helpers stop first, while it can still be told; then this
            // computer's pairing there ends (`unpairThere`); then it
            // is forgotten here. Nothing new is admitted there from the stop
            // until Remove is over, whatever ends it. Remove waits for the
            // stop only where helpers work there, at most as long as it takes
            // (`REMOVE_STOP`), and never for "removed", which follows it.
            const stop = yield* Effect.forkIn(leave(id, "stop"), scope);
            // One bound for both waits from the press.
            const stopping = yield* Effect.forkIn(
              Fiber.await(stop).pipe(Effect.timeoutOption(REMOVE_STOP)),
              scope,
            );
            const stopped = Fiber.await(stopping);
            const unpaired = yield* Effect.gen(function* () {
              if (((yield* Ref.get(helpers))[id] ?? 0) > 0) yield* stopped;
              const said = yield* unpairThere(id);
              yield* changes(
                Effect.gen(function* () {
                  const rest = (yield* Ref.get(held)).filter((each) => each.id !== id);
                  yield* write(rest);
                  yield* Ref.set(held, rest);
                  forgetSaid(id);
                }),
              );
              return said;
            }).pipe(
              Effect.ensuring(
                Effect.asVoid(Effect.forkIn(Effect.andThen(stopped, leave(id, "removed")), scope)),
              ),
            );
            yield* tellChanged;
            return { there: unpaired } satisfies Removed;
          }),
          turn: Effect.fn("Computers.turn")(function* (id: string, on: boolean) {
            if (Option.isSome(refused)) return yield* refused.value;
            yield* recordOf(id);
            yield* changes(
              Effect.gen(function* () {
                const next = (yield* Ref.get(held)).map((each) => {
                  if (each.id !== id) return each;
                  const { off: _off, ...rest } = each;
                  return on ? rest : { ...rest, off: true as const };
                });
                yield* write(next);
                yield* Ref.set(held, next);
              }),
            );
            // The row says what the person chose at the press; what was
            // admitted there before finishes behind it.
            yield* tellChanged;
            yield* (yield* Ref.get(leaving))(id, on ? "on" : "off");
          }),
          ticket: ticketOf,
          pressFor: Effect.fn("Computers.pressFor")(function* (id: string, to: string) {
            const record = yield* askable(id);
            const said = yield* whoIs(record.origin, record.session, record.name, record.id);
            if (said.id !== id) return yield* new ComputerNotTheSame({ computer: record.name });
            // A development run on either side: nothing updates it from here.
            if (here === undefined || (said.version !== undefined && said.release !== true))
              return { kind: "devRun" } satisfies PressFor;
            // A Matter from before a version was said is older than any that says one.
            const there = releaseOf(said);
            if (there === undefined)
              return {
                kind: "press",
                from: undefined,
                press: { kind: "tooOld" },
              } satisfies PressFor;
            if (compareVersions(there, to) >= 0) return { kind: "current" } satisfies PressFor;
            return {
              kind: "press",
              from: there,
              press: yield* pressAt(record, to),
            } satisfies PressFor;
          }),
          behind: Effect.fn("Computers.behind")(function* (id: string) {
            const record = yield* askable(id);
            const said = yield* whoIs(record.origin, record.session, record.name, record.id);
            if (said.id !== id) return yield* new ComputerNotTheSame({ computer: record.name });
            return sameMatter(said) ? null : yield* behindOf(record, said);
          }),
          lost: Effect.fn("Computers.lost")(function* (
            id: string,
            why: "unanswered" | "closed",
            underWay: number,
          ) {
            // Removed meanwhile: nothing to say of it.
            const record = (yield* Ref.get(held)).find((each) => each.id === id);
            if (!record) return;
            boughtLast.set(id, false);
            yield* awayTo.tell(id);
            const under =
              underWay === 0
                ? ""
                : `, with ${underWay} ${underWay === 1 ? "request" : "requests"} under way that may have reached it`;
            yield* Effect.log(
              `${record.name} went away: ${why === "unanswered" ? "its checks went unanswered" : "its connection closed"}${under}`,
            );
          }),
          named: Effect.fn("Computers.named")(function* (id: string) {
            yield* Effect.gen(function* () {
              const record = yield* askable(id);
              const said = yield* whoIs(record.origin, record.session, record.name, record.id);
              if (said.id === id) yield* namedNow(record, said);
            }).pipe(
              Effect.catch((failure) =>
                Effect.logWarning(`A computer's new name wasn't asked: ${failure.message}`),
              ),
            );
          }),
          update: Effect.fn("Computers.update")(function* (id: string, from: string, to: string) {
            const { origin, session, name } = yield* askable(id);
            // This one's release, or the one it restarts into next.
            const ready = (yield* updates.view).ready;
            if (to !== here && !(ready?.how === "restart" && ready.version === to))
              return { kind: "changed" } as const;
            // Its own check may download the release first: the answer waits
            // for it, up to the row's own bound. No answer is an unknown
            // outcome, never a restart.
            const answered = yield* exchange(
              at(origin, { pathname: COMPUTER_UPDATE_PATH, search: "" }, session),
              "POST",
              notReached(name),
              { type: "application/json", text: askedText({ from, to }) },
            ).pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(UPDATING_MS),
                orElse: () => Effect.succeed(undefined),
              }),
              Effect.orElseSucceed(() => undefined),
            );
            if (!answered) return { kind: "unanswered" } as const;
            if (saysNotPaired(answered.headers))
              return yield* new ComputerUnpaired({ computer: name });
            // A gateway's answer in front of it: whether it restarts is
            // unknown, and nothing presses again by itself.
            if (GATEWAY.has(answered.status)) return { kind: "unanswered" } as const;
            const answer =
              answered.status === 200 ? decodeAnswer(answered.body.toString()) : Option.none();
            if (Option.isNone(answer)) return yield* new ComputerAnsweredWrong({ computer: name });
            const said = answer.value;
            if (said.restarts) return { kind: "restarting" } as const;
            if (said.refusal === "busy")
              return { kind: "refused", version: said.updates.version, why: "busy" } as const;
            if (said.refusal === "changed") return { kind: "changed" } as const;
            // What stops a press there says why first; else its own refusal.
            const press = pressOf(said, to);
            return {
              kind: "refused",
              version: said.updates.version,
              why:
                press.kind !== "ready"
                  ? press.kind
                  : said.refusal === "otherFormat"
                    ? "otherFormat"
                    : "notReady",
            } satisfies UpdateOutcome;
          }),
          // The one gate an agent's ask goes through too (`runsThisMatter`):
          // asked again a minute after it said another; never asked for it
          // before it said anything, nor where it can't be reached now.
          knownAs: (id) =>
            Effect.suspend(() => {
              const known = knownAs.get(id);
              if (known !== undefined) return Effect.succeed(known);
              return Effect.gen(function* () {
                const record = yield* askable(id);
                const said = yield* whoIs(record.origin, record.session, record.name, record.id);
                if (said.id !== id) return yield* new ComputerNotTheSame({ computer: record.name });
                // Every Matter this one works with says it: one that doesn't runs another.
                if (said.you === undefined || !sameMatter(said))
                  return yield* new ComputerOutdated({ computer: record.name });
                return said.you;
              });
            }),
          outdated: (id) =>
            Effect.gen(function* () {
              if (alike.get(id)?.same !== false) return false;
              return !(yield* runsThisMatter(id, yield* askable(id)));
            }).pipe(Effect.orElseSucceed(() => false)),
          helpersOpen: (open) => Effect.andThen(Ref.set(helpers, open), tellChanged),
          onLeaving: (hook) => Ref.set(leaving, hook),
          tool: (id, call, within) =>
            Effect.flatMap(
              encodeTool({ ...call, build: __MATTER_BUILD__ } as ComputerToolAsked),
              // A call may change something there: never sent twice.
              (text) => agentAsk(id, COMPUTER_TOOL_PATH, text, within, decodeToolAnswer, false),
            ),
          follow: (id, truth) =>
            Effect.flatMap(encodeHelpers({ ...truth, build: __MATTER_BUILD__ }), (text) =>
              agentAsk(
                id,
                COMPUTER_HELPERS_PATH,
                text,
                Duration.sum(Duration.millis(truth.waitMs), FOLLOW_HEADROOM),
                decodeHelpersAnswer,
                // X's whole truth, applied as state: the same twice changes nothing.
                true,
              ),
            ),
          forward: (id, request, asked) => {
            const found = Ref.getUnsafe(held).find((each) => each.id === id);
            if (!found) return Promise.resolve(new Response(null, { status: 404 }));
            if (found.off) return Promise.resolve(new Response(null, { status: 502 }));
            if (request.method !== "GET" && request.method !== "HEAD")
              return Promise.resolve(new Response(null, { status: 405 }));
            return forwarded(request, at(found.origin, asked, found.session), {
              compress: true,
            }).then((answer) => asThisPage(answer, originsAt(found.origin), computerOrigins(id)));
          },
          wentAway: awayTo.heard,
          cameBack: backTo.heard,
          peerExchange: (id, req) =>
            Effect.gen(function* () {
              const record = yield* askable(id).pipe(Effect.option);
              if (Option.isNone(record)) return { kind: "unreachable" as const };
              const { origin, session } = record.value;
              const target = at(
                origin,
                { pathname: req.pathname, search: req.search ?? "" },
                session,
              );
              const answered = yield* exchangedBounded(
                target,
                req.method,
                req.headers ?? {},
                req.body,
                req.maxBytes,
              ).pipe(
                Effect.timeoutOrElse({
                  duration: Duration.millis(req.timeoutMs),
                  orElse: () => Effect.fail({ tooLarge: false }),
                }),
                Effect.result,
              );
              if (answered._tag === "Failure") {
                return answered.failure.tooLarge
                  ? ({ kind: "tooLarge" } as const)
                  : ({ kind: "unreachable" } as const);
              }
              const response = answered.success;
              if (saysNotPaired(response.headers)) return { kind: "unpaired" as const };
              if (response.status === 502 || response.status === 503 || response.status === 504) {
                return { kind: "unreachable" as const };
              }
              return {
                kind: "answered" as const,
                status: response.status,
                headers: response.headers,
                body: response.body,
              };
            }),
          isReachableMatter: (id) =>
            Effect.gen(function* () {
              const record = yield* askable(id).pipe(Effect.option);
              if (Option.isNone(record)) return false;
              const { origin, session, name } = record.value;
              const said = yield* whoIs(origin, session, name, id).pipe(Effect.option);
              return Option.isSome(said) && said.value.id === id;
            }),
          loopback: (id, port, installation) => {
            const found = Ref.getUnsafe(held).find((each) => each.id === id);
            if (!found || found.off) return undefined;
            const asked = {
              pathname: COMPUTER_LOOPBACK_PATH,
              search: `?port=${port}${installation === undefined ? "" : `&installation=${installation}`}`,
            };
            try {
              return upgraded(at(found.origin, asked, found.session));
            } catch {
              // Outside the person's own network: asked of nobody.
              return undefined;
            }
          },
        });
      }),
    );

  static readonly layer = Computers.layerWith(directly);
}
