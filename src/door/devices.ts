import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Agent, request } from "node:http";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { PAIR_HEADER, PAIR_PATH } from "../contract/computer-paths.ts";
import { KNOCK_AGAIN_MS } from "../contract/computers.ts";
import {
  type DeviceRecord,
  type DevicesUnreadable,
  deviceRecordSchema,
  openDevices,
  writeDevices,
} from "../home/devices.ts";
import { type DoorPorts, keepForward, type LeftPorts } from "../home/door-ports.ts";
import { HomeRecordInvalid, type Unsaved } from "../home/file.ts";
import { HomeFiles } from "../home/home-files.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { pollerOf } from "../quark-host/poller.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import {
  DEVICE_UNUSED_MS,
  type DevicesReach,
  type DevicesView,
  PAIRING_LINK_MS,
  type PairedDevice,
} from "../sdk/devices.ts";
import { NAME_MAX } from "../sdk/naming.ts";
import { isOneLineName } from "../sdk/one-line-rule.ts";
import { problemOf } from "../sdk/problems.ts";
import type { Connection } from "./connection.ts";
import {
  funnelOffCommand,
  type LocalPort,
  machineName,
  serveCommand,
  stepOf,
  type TailnetFailure,
  type Tailscale,
  TailscaleFunnelOn,
  type TailscaleRefused,
  TailscaleTaken,
  tailscale,
  tailscaleProgram,
} from "./tailnet.ts";

/** How long a port on this computer has to say who holds it. */
const HOLDER_WITHIN_MS = 1_500;

/** Who holds Matter's address, at the port `holder` asked. */
type Holder = "matter" | "program" | "nobody" | "unknown";

/** Dedicated non-proxied loopback agent so `holderAt` probes bypass `http.globalAgent`. */
const loopbackAgent = new Agent({ keepAlive: false });

/** Who answers at `port` of `host`, where Serve sends Matter's address:
 * `matter` where `HEAD /pair` answers Matter's header, `program` for any
 * other answer or one that took the connection and said nothing in time,
 * `nobody` only where the connection is refused (nothing listens: a forward
 * left by a Matter that is gone), and `unknown` for anything else (no
 * answer to the connection at all, say), which is never reclaimed. */
const holderAt = (host: string, port: number): Effect.Effect<Holder> =>
  Effect.callback<Holder>((resume, signal) => {
    let connected = false;
    const asked = request(
      {
        host,
        port,
        method: "HEAD",
        path: PAIR_PATH,
        agent: loopbackAgent,
        timeout: HOLDER_WITHIN_MS,
        signal,
      },
      (answer) => {
        answer.resume();
        resume(Effect.succeed(answer.headers[PAIR_HEADER] === "1" ? "matter" : "program"));
      },
    );
    asked.on("socket", (socket) =>
      socket.once("connect", () => {
        connected = true;
      }),
    );
    asked.on("timeout", () => asked.destroy());
    asked.on("error", (error: NodeJS.ErrnoException) =>
      resume(
        Effect.succeed(
          connected ? "program" : error.code === "ECONNREFUSED" ? "nobody" : "unknown",
        ),
      ),
    );
    asked.end();
  });

/** Who holds the port on this computer Serve forwards to (`holderAt`): at
 * 127.0.0.1, or, for a forward written to `localhost`, at either loopback
 * address, nobody's only where both refuse and `unknown` where either
 * can't be told. */
const holder = ({ port, localhost }: LocalPort): Effect.Effect<Holder> =>
  localhost
    ? Effect.map(
        Effect.all([holderAt("127.0.0.1", port), holderAt("::1", port)], {
          concurrency: "unbounded",
        }),
        (both): Holder =>
          both.includes("unknown")
            ? "unknown"
            : both.includes("program")
              ? "program"
              : both.includes("matter")
                ? "matter"
                : "nobody",
      )
    : holderAt("127.0.0.1", port);

/** A device the person paired, as the door lets it in: it paired at `origin`. */
export interface Device extends Omit<PairedDevice, "connected"> {
  readonly origin: string;
}

/** Who asked for a link: a connection, whose page shows it until its sheet
 * closes, the page leaves or the connection ends; or the terminal the
 * server was started from, which is never Matter's screen. */
export type LinkAsker = Connection["Service"] | "terminal";

/** Add a computer's sheet, one to a page, among the pairing sheets a page
 * shows (`Devices.sheet`): no page's own sheet, named by a UUID, is named so. */
export const ADD_SHEET = "add";

/** What a browser redeeming a link gives: the link's token, the origin it
 * posted from, its own name, the code its screen shows, the address it
 * came from, when Tailscale said one, and, from another computer's Matter,
 * the ID it says it has. */
export interface Pairing extends PairingAsked {
  readonly token: string;
  readonly origin: string;
  readonly from?: string | undefined;
}

/** What the person is asked about a device that opened a link: its name, as
 * its browser says it, the four digits its screen shows and, from another
 * computer's Matter, the ID it says. None is a secret; no token is in it. */
export interface PairingAsked {
  readonly name: string;
  readonly code: string;
  readonly computer?: string | undefined;
}

/** Whoever asked for a link answers for the device that opens it: the
 * person's yes, on a card or at the terminal that made it, lets it in; any
 * other answer, none in time, or the ask ended, keeps it out. */
export type Approves = (asked: PairingAsked) => Effect.Effect<boolean>;

/** Another computer's Matter asking with no link (a knock): the origin it
 * posted to, the name it gives itself ("Matter on Mac"), the code its
 * screen shows, its ID, and the address Tailscale said it came from. */
export interface Knock extends Omit<KnockAsked, "machine"> {
  readonly origin: string;
  readonly from: string | undefined;
}

/** What the person is asked about a knock: the computer's name and ID, as
 * it says them, the code its screen shows, and its machine name as
 * Tailscale names the address it asked from. No token is in it. */
export interface KnockAsked extends PairingAsked {
  readonly computer: string;
  readonly machine: string;
}

/** The person's answer to a knock, on Matter's card alone. */
export type ApprovesKnock = (asked: KnockAsked) => Effect.Effect<boolean>;

/** What became of a link an agent asked for, once: the device the person
 * let in, by its name, or why none got in through it. Nothing of its token. */
export type LinkEnd =
  | { readonly paired: string }
  | {
      readonly ended: "refused" | "unanswered" | "closed" | "replaced" | "expired" | "unsaved";
    };

/** How long a device that opened a link, or a computer that knocked, waits
 * for the person's answer. */
const PAIRING_ASK = Duration.minutes(2);
/** How long Matter's quit waits for Tailscale to turn its forward off. */
const QUIT_TURN = Duration.seconds(3);
/** The gap between tries at the start's forward while Tailscale isn't ready,
 * twice as long after each, to an hour (`pollerOf`). */
const FORWARD_AGAIN = Duration.seconds(10);

/** The link good now, as Devices holds it (`link`). */
interface Good {
  readonly hash: Buffer;
  readonly made: number;
  readonly approves: Approves;
  /** The connection that asked for it; none for the terminal's. */
  readonly by?: string;
  /** Whether its asker's sheet shows it now. */
  readonly shown: boolean;
  readonly ends?: Deferred.Deferred<LinkEnd>;
}

/** Tells an agent's link, if `good` is one, what became of it: only its
 * first end is heard. */
const settle = (good: Good | undefined, end: LinkEnd) =>
  good?.ends ? Effect.asVoid(Deferred.succeed(good.ends, end)) : Effect.void;

/** A link's token that is wrong, used, replaced or older than five
 * minutes, or a device the person didn't let in: one refusal for all. */
export class PairingLinkRefused extends matterFailure<PairingLinkRefused>()(
  "PAIRING_LINK_REFUSED",
  {
    message: "This link no longer works.",
    guidance: "Make a new one in Settings → Connections, in Matter on the computer.",
  },
) {}

/** A knock not taken: Remote access is off, it didn't come from one of the
 * person's own computers on their Tailscale network (or that couldn't be
 * read), the person refused it, or refused one from its address within the
 * minute. One refusal for all. */
export class KnockRefused extends matterFailure<KnockRefused>()("KNOCK_REFUSED", {
  message: "This computer didn't let the other one in.",
}) {}
/** Nobody answered a knock's card in two minutes. */
export class KnockUnanswered extends matterFailure<KnockUnanswered>()("KNOCK_UNANSWERED", {
  message: "Nobody answered on this computer in two minutes.",
}) {}
/** A knock from an address within the minute after its last ended any way
 * but the person's yes: it waits, and nobody was asked. */
export class KnockWaits extends matterFailure<KnockWaits>()("KNOCK_WAITS", {
  message: "A knock from this address waits a minute after the last.",
}) {}
/** Another knock's card waits: one at a time. */
export class KnockBusy extends matterFailure<KnockBusy>()("KNOCK_BUSY", {
  message: "Another computer is asking this one now.",
}) {}

/** Unpairing a device, which is out at once, couldn't be saved. */
export class UnpairUnsaved extends matterFailure<UnpairUnsaved>()("UNPAIR_UNSAVED", {
  fields: { report: Schema.String },
  message: "Matter couldn't save that this device is unpaired.",
  guidance: "It stays out until Matter quits and is back when Matter starts again: unpair it then.",
}) {}

/** A name given that is nothing once trimmed. */
class DeviceNameEmpty extends matterFailure<DeviceNameEmpty>()("DEVICE_NAME_EMPTY", {
  message: "A device needs a name.",
}) {}
/** A name given that breaks a line or holds a control character. */
class DeviceNameNotOneLine extends matterFailure<DeviceNameNotOneLine>()(
  "DEVICE_NAME_NOT_ONE_LINE",
  { message: "A device's name is one line, with no control characters." },
) {}

/** The most a name the person gives a device holds: as much as any name
 * they give, a computer's included. */
const DEVICE_NAME_MAX = NAME_MAX;

/** A token's bytes: a link's and a device's alike. */
const TOKEN_BYTES = 32;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest();
/** The SHA-256 of a token's 32 bytes; none for what isn't a token. */
const hashOf = (token: string): Buffer | undefined => {
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== TOKEN_BYTES || bytes.toString("base64url") !== token) return undefined;
  return sha256(bytes);
};
/** A new token, as it is given out, and its hash, which is all that is kept. */
const freshToken = () => {
  const bytes = randomBytes(TOKEN_BYTES);
  return { token: bytes.toString("base64url"), hash: sha256(bytes) };
};

/** A record as the list shows it: nothing of its origin or token. */
const listedOf = ({ id, name, paired, used, from, computer }: DeviceRecord) => ({
  id,
  name,
  paired,
  ...(used === undefined ? {} : { used }),
  ...(from === undefined ? {} : { from }),
  ...(computer === undefined ? {} : { computer }),
});
const deviceOf = (record: DeviceRecord): Device => ({
  ...listedOf(record),
  origin: record.origin,
});

/** Whether two times fall on one day of the computer's calendar. */
const sameDay = (one: number, other: number) =>
  new Date(one).toDateString() === new Date(other).toDateString();
/** Whether `record` went unused for 400 days by `now`: since a page of it
 * was last let in, or since it paired. */
const unused = ({ used, paired }: DeviceRecord, now: number) =>
  now - (used ?? paired) >= DEVICE_UNUSED_MS;
const decodeRecord = Schema.decodeUnknownEffect(deviceRecordSchema);

/**
 * The devices the person paired, which of them have a page open, and the
 * one link that pairs the next: the one owner of `devices.json`, read once
 * as it is built and held in memory. A link lives in memory only: one at a
 * time, good until it is used, a new one from anyone replaces it, five
 * minutes pass by the `Clock`, or Matter stops; nothing of it reaches a
 * file, a log or an agent. A device that opens it spends it, and is let in
 * only at the yes of whoever asked for it, within two minutes. The day a
 * page of a device is first let in is written once a day; one unused for
 * 400 days is refused, and unpaired as Matter starts or the list is read.
 * While a page shows it, its sheet open, Matter's windows reach no agent; its
 * sheet's closing, its page's leaving and its connection's end only stop it
 * being shown, but end one an agent asked for, which hears once what became
 * of it. The person's, a page's or the terminal's, is one fact every
 * connection of theirs reads (`linkLeft`, `kept`) and any can end (End it). A device is let in
 * only once its record is saved, and is out the moment it is unpaired,
 * before the file is written. While the file can't be read, no device is let
 * in, no link is made or redeemed, and the file is left as it is.
 */
export class Devices extends Context.Service<
  Devices,
  {
    /** The paired devices, for Settings → Connections, once those unused
     * for 400 days are unpaired. */
    readonly view: Effect.Effect<DevicesView>;
    /** Whether the person's devices can reach Matter, read from Tailscale
     * now, once the door listens. */
    readonly reach: Effect.Effect<DevicesReach>;
    /** Keeps the person's switch, turns Serve's forward of the address to
     * the door on or off, at the person's switch or their yes to an agent's
     * card, then answers the reach Tailscale says now. */
    readonly serve: (on: boolean) => Effect.Effect<DevicesReach, TailscaleRefused>;
    /** Matter's forward, for the scope this runs in, once the door listens:
     * turned on to this start's door, while the switch is on, once Tailscale
     * is ready, without waiting for it: while it isn't, tried again on a pace
     * (`FORWARD_AGAIN`) and as it is known to answer, until it is set, refused
     * or left as it is, or the switch is turned; turned off as the scope
     * closes, while the switch is on then, for at most a second. */
    readonly forward: Effect.Effect<void, never, Scope.Scope>;
    /** Another computer answered over Tailscale: a forward that waits for
     * Tailscale to be ready is tried now. */
    readonly tailscaleAnswered: Effect.Effect<void>;
    /** Hears the view each time a device pairs or is unpaired, or its first
     * page opens or its last closes. */
    readonly heard: Listeners<DevicesView>["heard"];
    /** Hears the reach after each turn of Serve, the switch's or an
     * agent's: a page that shows it reads it without asking. */
    readonly turned: Listeners<DevicesReach>["heard"];
    /** Hears each device that paired, once it is saved. */
    readonly paired: Listeners<Device>["heard"];
    /** Hears each link spent, as a device opens it: whatever shows it closes. */
    readonly linkSpent: Listeners<void>["heard"];
    /** Hears Remote access turned off, the switch's or an agent's at the
     * person's yes: every device's connection ends, and nobody comes in
     * until it is on again (`open`). Its devices stay paired. */
    readonly off: Listeners<void>["heard"];
    /** Whether the person's switch, as kept, lets devices in now: off, the
     * door admits none of them, whatever Tailscale answers or still forwards. */
    readonly open: () => boolean;
    /** Hears the ID of each device unpaired, as it leaves memory, before its
     * file is written: whoever holds its connections ends them. */
    readonly unpaired: Listeners<string>["heard"];
    /** The door listens at `ports`: links and the address name the
     * address's, and Serve's runs and command both. `left` is where this
     * home was reached before, where that moved: its own forward there is
     * this home's to replace, or to turn off. */
    readonly listening: (ports: DoorPorts, left?: LeftPorts) => Effect.Effect<void>;
    /** A page of device `id`, come `from` the address Tailscale said, is
     * open for the scope this runs in; the first of a day, or the first from
     * another address, writes that day and that address. */
    readonly opened: (id: string, from?: string) => Effect.Effect<void, never, Scope.Scope>;
    /** The port of the address the door listens at, which names the session's
     * cookie (`sessionCookieName`); none before it listens, when no request
     * is anyone's. */
    readonly address: () => number | undefined;
    /** A new link for `asker`, in place of the last: its text, with its
     * token in the fragment. A connection's shows on its page. `approves`
     * answers for the device that opens it. With `ends`, an agent asked for
     * it, and `ends` hears once what became of it, by this link alone. */
    readonly link: (
      asker: LinkAsker,
      approves: Approves,
      ends?: Deferred.Deferred<LinkEnd>,
    ) => Effect.Effect<
      string,
      DevicesUnreadable | TailnetFailure | TailscaleFunnelOn | TailscaleTaken
    >;
    /** A one-use link for this computer's own server to hand a computer it
     * added (`Computers.letIn`), apart from the one link a page or an agent
     * holds, which it neither replaces nor ends: good only for the scope
     * this runs in, so it is dead however that ends, and no page, log or
     * agent sees it. `approves` and `ends` are as a link's. */
    readonly lend: (
      approves: Approves,
      ends: Deferred.Deferred<LinkEnd>,
    ) => Effect.Effect<
      string,
      DevicesUnreadable | TailnetFailure | TailscaleFunnelOn | TailscaleTaken,
      Scope.Scope
    >;
    /** Whether a page shows a link of this computer's that works (not used,
     * replaced or five minutes old), or a page of this computer's says it
     * shows a pairing sheet (`sheet`), whichever computer's link or code is
     * on it. While one does, nothing of Matter's windows reaches an agent:
     * the one answer the window tools read. */
    readonly linkShown: Effect.Effect<boolean>;
    /** Hears each time `linkShown` may have turned true: a link made for a
     * page, or a page saying it shows a sheet. What lasts while windows are
     * seen (a recording) ends then. */
    readonly showing: Listeners<void>["heard"];
    /** A page of `connection` shows the pairing sheet `sheet` names among its
     * page's, from `true` until `false` or its connection's end: Pair a
     * device for any computer's link, an agent's ask, or Add a computer,
     * which takes another computer's link and code. */
    readonly sheet: (
      connection: Connection["Service"],
      sheet: string,
      shows: boolean,
    ) => Effect.Effect<void>;
    /** The link `connection` asked for no longer shows, as its sheet closes
     * or its page leaves: the person's still works, an agent's ends. A newer
     * one, anyone's, is left as it is. */
    readonly hideLink: (connection: Connection["Service"]) => Effect.Effect<void>;
    /** Ends the person's link, whichever page made it, shown or not: End
     * it. An agent's is left: it ends with its sheet. */
    readonly endLink: Effect.Effect<void>;
    /** How long the person's link still works, in milliseconds, by this
     * owner's clock; none while there is none, an agent's being no person's. */
    readonly linkLeft: Effect.Effect<number | undefined>;
    /** Hears `linkLeft` each time it changes but by the clock: a link made,
     * used, replaced or ended. */
    readonly kept: Listeners<number | undefined>["heard"];
    /** Spends the link `pairing` names, asks its asker, and at their yes
     * saves a new device: its token, answered once, and only after the
     * device is saved. Refused, the link stays spent. */
    readonly redeem: (
      pairing: Pairing,
    ) => Effect.Effect<
      { readonly device: Device; readonly token: string },
      PairingLinkRefused | DevicesUnreadable | Unsaved
    >;
    /**
     * Another computer's Matter asking with no link: taken only while Remote
     * access is on and Funnel doesn't reach the door, from an address
     * Tailscale says is one of the person's own computers online, one at a
     * time, and not within a minute of one from that address refused,
     * unanswered or not the person's (`KnockWaits`). It asks `approves` and
     * at their yes within two minutes saves the computer as `redeem` does:
     * its token, answered once, after it is saved.
     */
    readonly knock: (
      knock: Knock,
      approves: ApprovesKnock,
    ) => Effect.Effect<
      { readonly device: Device; readonly token: string },
      KnockRefused | KnockUnanswered | KnockBusy | KnockWaits | DevicesUnreadable | Unsaved
    >;
    /** The device whose token `token` is, if it is one's. */
    readonly whose: (token: string) => Device | undefined;
    /** Whether `token` is the link's that works now, which this doesn't
     * spend: a link this computer made, given back to it to add. */
    readonly isLink: (token: string) => boolean;
    /** Unpairs the device `id`, if it is paired: out of memory at once, then
     * saved. A save that fails leaves it out for this run. */
    readonly unpair: (id: string) => Effect.Effect<void, UnpairUnsaved>;
    /** Unpairs the devices `ids` names that are still paired, never `keep`
     * (the one asking, none from Matter's window), as Unpair does each, in
     * one save: how many went. A device paired since the person saw the
     * names stays. */
    readonly unpairOthers: (
      keep: string | undefined,
      ids: readonly string[],
    ) => Effect.Effect<number, UnpairUnsaved>;
    /** Gives the device `id`, if it is paired, the name the person chose,
     * trimmed and kept. */
    readonly rename: (
      id: string,
      name: string,
    ) => Effect.Effect<void, DeviceNameEmpty | DeviceNameNotOneLine | Unsaved>;
  }
>()("@matter/Devices") {
  /** Over `tailnet`, which reads this computer's Tailscale. */
  static readonly layerWith = (tailnet: Tailscale) =>
    Layer.effect(
      Devices,
      Effect.gen(function* () {
        const files = yield* HomeFiles;
        const { value, refused } = yield* openDevices;
        const held = yield* Ref.make<readonly DeviceRecord[]>(value.devices);
        /** The link good now: its token's hash, when it was made, who
         * answers for it, the connection that asked for it and whether its
         * sheet shows it, and, for an agent's, who hears what became of it. */
        const link = yield* Ref.make<Good | undefined>(undefined);
        /** The links lent to this computer's server, each for its own scope. */
        const lent = yield* Ref.make<ReadonlySet<Good>>(new Set());
        /** The connections whose page shows a sheet that takes another
         * computer's link. */
        /** The pairing sheets each connection's page says it shows. */
        const sheets = yield* Ref.make<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
        const sheetsOf = (connection: string, names: ReadonlySet<string> | undefined) =>
          Ref.update(sheets, (before) => {
            const after = new Map(before);
            if (names) after.set(connection, names);
            else after.delete(connection);
            return after;
          });
        const ports = yield* Deferred.make<DoorPorts>();
        /** Where this home was reached before this start, where that moved. */
        const left = yield* Ref.make<LeftPorts>({});
        /** Whether this run turned Serve's forward to its door on, and it
         * is still on: only then does it turn it off, as it quits. */
        const ours = yield* Ref.make(false);
        /** What Serve does with the address now, this home's old door
         * counted as its own, and a forward elsewhere on this computer asked
         * who holds it (`holder`): nobody's is no one's to keep, and is
         * replaced as a stale one is. */
        const servingNow = ({ address, door }: DoorPorts) =>
          Effect.gen(function* () {
            const { door: before } = yield* Ref.get(left);
            const served = yield* tailnet.serving(address, door, before);
            const taken: Exclude<Holder, "nobody"> | false =
              served.taken === false
                ? false
                : served.taken === "unknown"
                  ? "unknown"
                  : yield* Effect.map(holder(served.taken), (who) =>
                      who === "nobody" ? false : who,
                    );
            return { ...served, taken };
          });
        /** Whether a knock's card waits now, and when the person last
         * refused a knock from each address. */
        const knocking = yield* Ref.make(false);
        const refusedKnocks = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
        /** How many pages each device has open now. */
        const pages = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
        const address = yield* Ref.make<number | undefined>(undefined);
        /** The person's switch, as kept, whether Tailscale refused the forward
         * it asked for as Matter started, whether Serve was observed off or a
         * turn on was refused so a subsequent manual `sudo tailscale serve`
         * reconciles the switch on, and a counter of presses so a stale read
         * or failed turn never reverts a newer press. */
        const forwardOn = yield* Ref.make(false);
        const refusedAtStart = yield* Ref.make(false);
        const awaitingManualOn = yield* Ref.make(false);
        const serveGen = yield* Ref.make(0);
        /** The tries at the start's forward, while there are any, and what
         * has one made now: a turn of the switch ends them. */
        const forwarding = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);
        const tryNow = yield* Queue.sliding<void>(1);
        const tailscaleAnswered = Effect.asVoid(Queue.offer(tryNow, undefined));
        const own = yield* Effect.scope;
        /** The switch's turns, each finished whoever asked it, one at a time,
         * until Matter quits. */
        const turns = yield* Scope.fork(own);
        const turning = yield* Semaphore.make(1);
        /** The switch's presses, in the order they came, each from its check
         * of Serve until it is kept: one waits for those ahead at most their
         * checks (Tailscale's read and `HOLDER_WITHIN_MS` each), never a turn. */
        const pressing = yield* Semaphore.make(1);
        // Its own clock, whoever asks: a page's day and a device's age are
        // told by one.
        const clock = yield* Clock.Clock;
        const today = Effect.sync(() => clock.currentTimeMillisUnsafe());
        // One change at a time, each finished once begun; quit waits for it.
        const lane = yield* Semaphore.make(1);
        yield* Effect.addFinalizer(() => lane.withPermit(Effect.void));
        const changed = listeners<DevicesView>();
        const turnedTo = listeners<DevicesReach>();
        const pairedTo = listeners<Device>();
        const unpairedTo = listeners<string>();
        const offTo = listeners<void>();
        const spentTo = listeners<void>();
        const keptTo = listeners<number | undefined>();
        const showingTo = listeners<void>();
        const write = (devices: readonly DeviceRecord[]) =>
          Effect.provideService(writeDevices(devices), HomeFiles, files);
        const changes = <A, E>(work: Effect.Effect<A, E>) =>
          lane.withPermit(work).pipe(Effect.uninterruptible);

        const view: Effect.Effect<DevicesView> = Effect.gen(function* () {
          if (Option.isSome(refused)) return { ok: false, problem: problemOf(refused.value) };
          const open = yield* Ref.get(pages);
          yield* expire;
          const devices = (yield* Ref.get(held)).map((record) => ({
            ...listedOf(record),
            connected: open.has(record.id),
          }));
          return { ok: true, devices };
        });
        const tellChanged = Effect.flatMap(view, changed.tell);

        /** Adds `by` pages of device `id`: the view is told when its first
         * opens or its last closes. */
        const count = (id: string, by: 1 | -1) =>
          Effect.flatMap(
            Ref.modify(pages, (before) => {
              const now = (before.get(id) ?? 0) + by;
              const after = new Map(before);
              if (now > 0) after.set(id, now);
              else after.delete(id);
              return [before.has(id) !== after.has(id), after] as const;
            }),
            (flipped) => (flipped ? tellChanged : Effect.void),
          );

        /** How long the person's link still works: none for an agent's. */
        const keptLeft = Effect.gen(function* () {
          const good = yield* Ref.get(link);
          if (good === undefined || good.ends) return undefined;
          const left = PAIRING_LINK_MS - ((yield* Clock.currentTimeMillis) - good.made);
          return left > 0 ? left : undefined;
        });
        /** Every page hears how long the person's link has left now. */
        const tellKept = Effect.flatMap(keptLeft, keptTo.tell);

        /** A link that ended before any device opened it: an agent's hears
         * why, and every page hears a link is gone, so no sheet keeps
         * showing a code that no longer works. */
        const gone = (ended: Good | undefined, why: "replaced" | "closed") =>
          ended
            ? Effect.all([settle(ended, { ended: why }), spentTo.tell(), tellKept], {
                discard: true,
              })
            : Effect.void;

        /** Hides the link `connection` shows; an agent's ends instead. */
        const hide = (connection: string) =>
          Effect.flatMap(
            Ref.modify(link, (good): [Good | undefined, Good | undefined] => {
              if (good?.by !== connection || !good.shown) return [undefined, good];
              if (good.ends) return [good, undefined];
              return [undefined, { ...good, shown: false }];
            }),
            (ended) => gone(ended, "closed"),
          );

        const reachNow: Effect.Effect<DevicesReach> = Effect.gen(function* () {
          const listened = yield* Deferred.await(ports);
          const { address, door } = listened;
          const gen = yield* Ref.get(serveGen);
          const [name, served, program] = yield* Effect.all(
            [
              Effect.result(tailnet.name),
              Effect.result(servingNow({ address, door })),
              tailscaleProgram(),
            ],
            { concurrency: "unbounded" },
          );
          if (name._tag === "Failure") return { kind: "step", step: stepOf(name.failure) };
          // Unknown is never shown as off, nor turned: a forward may be there all the same.
          if (served._tag === "Failure") return { kind: "unknown" };
          const { forwards, taken, funnel } = served.success;
          // On the internet: a failure, whatever is forwarded.
          if (funnel)
            return {
              kind: "funnel",
              address: `https://${name.success}:${address}`,
              command: funnelOffCommand(program, funnel),
            };
          // Another Matter's, or another program's: never taken over. Another
          // program's comes with the command that frees the address.
          if (taken === "unknown") return { kind: "unknown" };
          if (taken === "matter") return { kind: "taken" };
          if (taken === "program")
            return { kind: "taken", command: serveCommand(program, false, address, door) };
          // Each written by the server, from the program it would run
          // itself, to turn the forward the other way.
          const at = `https://${name.success}:${address}`;
          if (forwards) {
            // Serve forwards our door now after being off or refused (e.g. the
            // person ran `sudo tailscale serve --bg` on Linux): persist the
            // switch on so restarts keep the door open, while leaving `ours`
            // false so quit leaves the manual forward alone. An explicit Off
            // whose Serve teardown was refused never sets `awaitingManualOn`,
            // so relaunch + reading status never silently reopens access.
            if (
              !Ref.getUnsafe(forwardOn) &&
              (yield* Ref.get(awaitingManualOn)) &&
              (yield* Ref.get(serveGen)) === gen
            ) {
              yield* Ref.set(awaitingManualOn, false);
              yield* Ref.set(refusedAtStart, false);
              yield* keep(listened, true);
            }
            return {
              kind: "address",
              address: at,
              command: serveCommand(program, false, address, door),
            };
          }
          if ((yield* Ref.get(serveGen)) === gen) yield* Ref.set(awaitingManualOn, true);
          const refused = yield* Ref.get(refusedAtStart);
          return {
            kind: "command",
            address: at,
            command: serveCommand(program, true, address, door),
            ...(refused ? { refused: true as const } : {}),
          };
        });

        /** Whether Serve's set-up lets someone new ask to be let in now, by
         * a link or a knock, read each time: never while Funnel puts the
         * address on the internet, another's forward holds it, or Matter
         * can't tell what Serve does with it. The ports, where it does. */
        const admits = Effect.gen(function* () {
          const listened = yield* Deferred.await(ports);
          const served = yield* servingNow(listened);
          if (served.funnel) return yield* new TailscaleFunnelOn();
          if (served.taken) return yield* new TailscaleTaken();
          return listened;
        });

        /** Where a link of this computer's opens, but its token: none while
         * the devices can't be read, Tailscale gives no name, Funnel puts the
         * address on the internet or another's forward holds it. */
        const linkAt = Effect.gen(function* () {
          if (Option.isSome(refused)) return yield* refused.value;
          const name = yield* tailnet.name;
          const { address } = yield* admits;
          return `https://${name}:${address}/pair#`;
        });

        /** One try at the start's forward, which fails while Tailscale isn't
         * ready: nothing is turned, and Tailscale's step is what the page says. */
        const tryForward = (listened: DoorPorts) =>
          Effect.gen(function* () {
            const { address, door } = listened;
            const [, { forwards, taken }] = yield* Effect.all(
              [tailnet.name, servingNow(listened)],
              { concurrency: "unbounded" },
            );
            if (taken !== false) {
              // Nothing is overwritten: the page says why.
              yield* Effect.logWarning(
                "Serve sends Matter's address elsewhere on this computer, so Matter left it as it is",
              );
              return yield* turnedTo.tell(yield* reachNow);
            }
            if (forwards) {
              // Serve already forwards Matter's address to this door (e.g. a
              // manual `sudo tailscale serve --bg` on Linux): leave it as is
              // without re-running `serve`, and don't mark `ours` so quit leaves it.
              return yield* turnedTo.tell(yield* reachNow);
            }
            // Marked before the turn: a quit while Tailscale turns it turns it off.
            yield* Ref.set(ours, true);
            const turned = yield* Effect.result(tailnet.serve(true, address, door));
            if (turned._tag === "Failure") {
              yield* Ref.set(ours, false);
              // The switch reads off, so it is off: the person sees the
              // refusal and turns it on again, and no later start opens
              // Matter behind a switch that shows off.
              yield* Ref.set(refusedAtStart, true);
              yield* Ref.set(awaitingManualOn, true);
              yield* keep(listened, false);
              yield* Effect.logWarning("Tailscale refused Matter's forward as it started");
            }
            // A page already open hears the start's turn as any other.
            yield* turnedTo.tell(yield* reachNow);
          });

        /** The start's forward, tried until a try ends one way or another:
         * now, then on the pace, and as Tailscale is known to answer. */
        const tryingForward = (listened: DoorPorts) =>
          Effect.scoped(
            Effect.gen(function* () {
              const ended = yield* Deferred.make<void>();
              const checkNow = yield* pollerOf(yield* SubscriptionRef.make(true)).every(
                FORWARD_AGAIN,
                Effect.andThen(tryForward(listened), Deferred.succeed(ended, undefined)),
                // Said once as it begins to wait, not at each try; a bug each time.
                (now, before) =>
                  Exit.isFailure(now) &&
                  (before === undefined
                    ? !Cause.hasInterruptsOnly(now.cause)
                    : Cause.hasDies(now.cause))
                    ? Effect.logWarning("Matter's forward waits for Tailscale", now.cause)
                    : Effect.void,
              );
              yield* Queue.take(tryNow).pipe(
                Effect.andThen(Effect.exit(checkNow)),
                Effect.forever,
                Effect.forkScoped,
              );
              yield* Deferred.await(ended);
            }),
          );

        /** Unpairs each device `leaves` picks, from leaving memory to their
         * one write, finished once begun: how many went. */
        const unpairing = (leaves: (record: DeviceRecord) => boolean) =>
          Effect.gen(function* () {
            // Out at once, whatever is being written: only their own write waits.
            const out = yield* Ref.modify(held, (before) => [
              before.filter(leaves).map(({ id }) => id),
              before.filter((each) => !leaves(each)),
            ]);
            if (out.length === 0) return 0;
            // The one link there may be goes too: a device unpaired may have
            // made it, and it would let that device straight back in.
            yield* gone(yield* Ref.getAndSet(link, undefined), "replaced");
            for (const id of out) yield* unpairedTo.tell(id);
            yield* tellChanged;
            // What is held when its turn comes: writes stay in order, the last whole.
            yield* changes(Effect.flatMap(Ref.get(held), write)).pipe(
              Effect.mapError((unsaved) => new UnpairUnsaved({ report: unsaved.report })),
            );
            return out.length;
          }).pipe(Effect.withSpan("Devices.unpair"), Effect.uninterruptible);

        /** Keeps the person's switch as `on`, here and in the home. */
        const keep = (listened: DoorPorts, on: boolean) =>
          Effect.andThen(
            Ref.set(forwardOn, on),
            Effect.provideService(keepForward(listened, on), HomeFiles, files).pipe(
              Effect.catch(({ report }) =>
                Effect.logError(`Matter couldn't keep the Remote access switch: ${report}`),
              ),
            ),
          );

        /** `record`, let in: saved, every page told, and its device. */
        const save = (record: DeviceRecord) =>
          Effect.gen(function* () {
            yield* changes(
              Effect.gen(function* () {
                yield* write([...(yield* Ref.get(held)), record]);
                // Added to what is held now: a device unpaired during the write stays out.
                yield* Ref.update(held, (all) => [...all, record]);
              }),
            );
            const device = deviceOf(record);
            yield* tellChanged;
            yield* pairedTo.tell(device);
            return device;
          });

        /** Unpairs each device unused for 400 days, as Unpair does. */
        const expire: Effect.Effect<void> = Effect.gen(function* () {
          const now = yield* today;
          yield* unpairing((each) => unused(each, now)).pipe(
            Effect.catch(({ report }) =>
              Effect.logError(`Matter couldn't save that an unused device is unpaired: ${report}`),
            ),
          );
        });

        /** Writes the day a page of `id` is let in, and the address it came
         * `from`, unless both are written already: in the file's lane, after
         * what was asked before it. The day's first time stays that day's. */
        const usedNow = (id: string, from: string | undefined) =>
          Effect.gen(function* () {
            const now = yield* today;
            /** When `each` was first let in today, if it was. */
            const firstToday = ({ used }: DeviceRecord) =>
              used !== undefined && sameDay(used, now) ? used : undefined;
            const due = (all: readonly DeviceRecord[]) =>
              all.some(
                (each) =>
                  each.id === id &&
                  (firstToday(each) === undefined || (from !== undefined && each.from !== from)),
              );
            const mark = (all: readonly DeviceRecord[]) =>
              all.map((each) =>
                each.id === id
                  ? {
                      ...each,
                      used: firstToday(each) ?? now,
                      ...(from === undefined ? {} : { from }),
                    }
                  : each,
              );
            if (!due(yield* Ref.get(held))) return;
            const wrote = yield* changes(
              Effect.gen(function* () {
                const all = yield* Ref.get(held);
                if (!due(all)) return false;
                yield* write(mark(all));
                // Marked in what is held now: a device unpaired during the write stays out.
                yield* Ref.update(held, mark);
                return true;
              }),
            );
            if (wrote) yield* tellChanged;
          }).pipe(
            Effect.catch(({ report }) =>
              Effect.logError(`Matter couldn't save when a device was last used: ${report}`),
            ),
          );

        // A device unused for 400 days while Matter was closed goes as it starts.
        yield* expire;

        return Devices.of({
          view,
          reach: Effect.tap(reachNow, ({ kind }) =>
            // Tailscale is ready: a forward that waits for it needn't.
            kind === "command" || kind === "address" ? tailscaleAnswered : Effect.void,
          ),
          tailscaleAnswered,
          serve: Effect.fn("Devices.serve")(function* (on: boolean) {
            const listened = yield* Deferred.await(ports);
            const turned = yield* pressing.withPermit(
              Effect.gen(function* () {
                // Another's forward at the address, or one Matter can't read, is
                // neither replaced nor turned off: the switch stays off, and the
                // page says why.
                const served = yield* Effect.result(servingNow(listened));
                const taken = served._tag === "Failure" || served.success.taken !== false;
                const alreadyForwarding = served._tag === "Success" && served.success.forwards;
                /** The turn itself, after any under way, and what it came to. */
                const turn = (gen: number) =>
                  turning.withPermit(
                    Effect.gen(function* () {
                      if (!taken) {
                        // Only re-check live Serve state inside `turning` when the
                        // outer read saw an existing forward, so a rapid OFF→ON
                        // never skips `serve(true)` while normal OFF→ON does one check.
                        const current =
                          on && alreadyForwarding
                            ? yield* Effect.result(servingNow(listened))
                            : undefined;
                        const skip =
                          current !== undefined &&
                          current._tag === "Success" &&
                          (current.success.forwards || current.success.taken !== false);
                        if (!skip) {
                          if (on) yield* Ref.set(ours, true);
                          const result = yield* Effect.result(
                            tailnet.serve(on, listened.address, listened.door),
                          );
                          if (result._tag === "Failure") {
                            if (on) {
                              yield* Ref.set(ours, false);
                              if ((yield* Ref.get(serveGen)) === gen) {
                                yield* Ref.set(awaitingManualOn, true);
                                yield* keep(listened, false);
                              }
                            }
                            return yield* Effect.fail(result.failure);
                          }
                          // Until it is off, a quit turns it off.
                          if (!on) yield* Ref.set(ours, false);
                        }
                      }
                      const now = yield* reachNow;
                      yield* turnedTo.tell(now);
                      return now;
                    }),
                  );
                // One step: cut off before it, as its page goes, the start's tries
                // go on; after it, the turn is finished whoever still waits for it.
                return yield* Effect.gen(function* () {
                  // The person's turn takes the place of the start's: a try under
                  // way ends first, so it turns nothing after this one.
                  const tries = yield* Ref.getAndSet(forwarding, undefined);
                  if (tries) yield* Fiber.interrupt(tries);
                  const gen = yield* Ref.updateAndGet(serveGen, (n) => n + 1);
                  yield* Ref.set(refusedAtStart, false);
                  yield* Ref.set(awaitingManualOn, false);
                  // Kept before the turn: Matter's next start does as the person said.
                  yield* keep(listened, on && !taken);
                  // Off, nobody stays in: what is in through the forward ends now,
                  // whatever Tailscale answers.
                  if (!on) yield* offTo.tell();
                  // Begun now, so turns keep the presses' order.
                  return yield* Effect.forkIn(turn(gen), turns, { startImmediately: true });
                }).pipe(Effect.uninterruptible);
              }),
            );
            return yield* Fiber.join(turned);
          }),
          forward: Effect.gen(function* () {
            const listened = yield* Deferred.await(ports);
            const { address, door } = listened;
            // Added first, so it runs after the start's turn below is ended.
            yield* Effect.addFinalizer(() =>
              Effect.gen(function* () {
                // A turn of the switch under way ends first, so it turns nothing after.
                yield* Scope.close(turns, Exit.void);
                if (!(yield* Ref.get(ours))) return;
                // Read again: a root someone put there since isn't Matter's
                // to remove. Unread in time, the forward stays, to a door
                // that is gone, and the next start takes it back.
                const { door: before } = yield* Ref.get(left);
                yield* tailnet.serving(address, door, before).pipe(
                  Effect.flatMap(({ taken }) =>
                    taken === false ? tailnet.serve(false, address, door) : Effect.void,
                  ),
                  Effect.timeoutOption(QUIT_TURN),
                  Effect.ignore,
                );
              }),
            );
            if (!(yield* Ref.get(forwardOn))) return;
            yield* Ref.set(forwarding, yield* Effect.forkScoped(tryingForward(listened)));
          }),
          heard: changed.heard,
          turned: turnedTo.heard,
          paired: pairedTo.heard,
          unpaired: unpairedTo.heard,
          linkSpent: spentTo.heard,
          off: offTo.heard,
          open: () => Ref.getUnsafe(forwardOn),
          listening: (listened, before = {}) =>
            Effect.all([
              Ref.set(left, before),
              Ref.set(address, listened.address),
              Ref.set(forwardOn, listened.forward === true),
              Deferred.succeed(ports, listened),
            ]).pipe(Effect.asVoid),
          opened: (id, from) =>
            Effect.acquireRelease(Effect.andThen(count(id, 1), usedNow(id, from)), () =>
              count(id, -1),
            ).pipe(Effect.asVoid),
          address: () => Ref.getUnsafe(address),
          link: (asker, approves, ends) =>
            Effect.gen(function* () {
              const at = yield* linkAt;
              const { token, hash } = freshToken();
              const made = yield* Clock.currentTimeMillis;
              const fresh: Good = {
                hash,
                made,
                approves,
                ...(typeof asker === "string" ? {} : { by: asker.id }),
                shown: typeof asker !== "string",
                ...(ends ? { ends } : {}),
              };
              // Its connection's end hides it, at once if it already ended:
              // never shown with nobody showing it. The one it replaces, an
              // agent's, hears so.
              yield* Effect.uninterruptible(
                Effect.gen(function* () {
                  yield* gone(yield* Ref.getAndSet(link, fresh), "replaced");
                  yield* tellKept;
                  if (fresh.shown) yield* showingTo.tell();
                  if (typeof asker !== "string")
                    yield* Scope.addFinalizer(asker.scope, hide(asker.id));
                  // An agent's ends at its five minutes, used or not: one
                  // spent by then is settled by its card.
                  if (ends)
                    yield* Effect.forkIn(
                      Effect.andThen(
                        Effect.sleep(PAIRING_LINK_MS),
                        Effect.flatMap(
                          Ref.modify(link, (good) =>
                            good === fresh ? [good, undefined] : [undefined, good],
                          ),
                          (ended) => settle(ended, { ended: "expired" }),
                        ),
                      ),
                      own,
                    );
                }),
              );
              return `${at}${token}`;
            }),
          lend: (approves, ends) =>
            Effect.gen(function* () {
              const at = yield* linkAt;
              const { token, hash } = freshToken();
              const good: Good = {
                hash,
                made: yield* Clock.currentTimeMillis,
                approves,
                shown: false,
                ends,
              };
              yield* Effect.acquireRelease(
                Ref.update(lent, (all) => new Set(all).add(good)),
                () =>
                  Ref.update(lent, (all) => {
                    const left = new Set(all);
                    left.delete(good);
                    return left;
                  }),
              );
              return `${at}${token}`;
            }),
          redeem: Effect.fn("Devices.redeem")(function* ({
            token,
            origin,
            name,
            code,
            from,
            computer,
          }) {
            if (Option.isSome(refused)) return yield* refused.value;
            const own = freshToken();
            const now = yield* Clock.currentTimeMillis;
            // Checked before the link is spent: one that can't be saved spends nothing.
            const record = yield* decodeRecord({
              id: randomUUID(),
              name,
              paired: now,
              ...(from === undefined ? {} : { from }),
              ...(computer === undefined ? {} : { computer }),
              origin,
              tokenHash: own.hash.toString("hex"),
            }).pipe(
              Effect.mapError(
                () => new HomeRecordInvalid({ report: "A device's name or origin doesn't fit" }),
              ),
            );
            const given = hashOf(token);
            const opens = (good: Good) =>
              given !== undefined &&
              now - good.made < PAIRING_LINK_MS &&
              timingSafeEqual(given, good.hash);
            // Taken in one step: of two redemptions at once, one spends it.
            const shared = yield* Ref.modify(link, (good) =>
              good !== undefined && opens(good) ? [good, undefined] : [undefined, good],
            );
            const spent =
              shared ??
              (yield* Ref.modify(lent, (all): [Good | undefined, ReadonlySet<Good>] => {
                const found = [...all].find(opens);
                if (!found) return [undefined, all];
                const left = new Set(all);
                left.delete(found);
                return [found, left];
              }));
            if (!spent) return yield* new PairingLinkRefused();
            // A page's or an agent's: every sheet showing it gives way.
            if (shared) {
              yield* spentTo.tell();
              yield* tellKept;
            }
            // Nothing is saved until the yes; a no, none in two minutes, or
            // the device giving up (this redemption interrupted) ends the ask.
            // An agent's link hears each end, and the device saved, by name.
            return yield* Effect.gen(function* () {
              const answered = yield* spent
                .approves({ name, code, computer })
                .pipe(Effect.timeoutOption(PAIRING_ASK));
              if (Option.isNone(answered) || !answered.value) {
                yield* settle(spent, {
                  ended: Option.isNone(answered) ? "unanswered" : "refused",
                });
                return yield* new PairingLinkRefused();
              }
              const device = yield* save(record).pipe(
                Effect.tapError(() => settle(spent, { ended: "unsaved" })),
              );
              yield* settle(spent, { paired: device.name });
              return { device, token: own.token };
            }).pipe(Effect.onInterrupt(() => settle(spent, { ended: "unanswered" })));
          }),
          knock: Effect.fn("Devices.knock")(function* (knock, approves) {
            if (Option.isSome(refused)) return yield* refused.value;
            const { origin, name, code, computer, from } = knock;
            // Off, nobody comes in; with no address Tailscale said, it isn't
            // from the person's network.
            if (!Ref.getUnsafe(forwardOn) || from === undefined) return yield* new KnockRefused();
            const now = yield* Clock.currentTimeMillis;
            const refusedAt = (yield* Ref.get(refusedKnocks)).get(from);
            if (refusedAt !== undefined && now - refusedAt < KNOCK_AGAIN_MS)
              return yield* new KnockWaits();
            const own = freshToken();
            const record = yield* decodeRecord({
              id: randomUUID(),
              name,
              paired: now,
              from,
              computer,
              origin,
              tokenHash: own.hash.toString("hex"),
            }).pipe(
              Effect.mapError(
                () => new HomeRecordInvalid({ report: "A device's name or origin doesn't fit" }),
              ),
            );
            // One card at a time: taken in one step, given back however it ends.
            if (yield* Ref.getAndSet(knocking, true)) return yield* new KnockBusy();
            return yield* Effect.gen(function* () {
              /** Ended any way but the person's yes, its asker given up
               * included: its address waits a minute, so no knock from it
               * reads Tailscale or raises a card meanwhile, and no peer
               * holds the one card by knocking again. */
              const wait = Effect.gen(function* () {
                const at = yield* Clock.currentTimeMillis;
                yield* Ref.update(refusedKnocks, (before) => {
                  const after = new Map(
                    [...before].filter(([, when]) => at - when < KNOCK_AGAIN_MS),
                  );
                  return after.set(from, at);
                });
              });
              const waits = <E>(failure: E) => Effect.andThen(wait, Effect.fail(failure));
              yield* Effect.gen(function* () {
                // Read now: one of the person's own computers, online, by its address.
                // A transient local Tailscale read failure refuses this knock
                // without locking out the peer's address for a minute.
                const peers = yield* Effect.result(tailnet.peers);
                if (peers._tag === "Failure") return yield* new KnockRefused();
                const peer = peers.success.find(({ addresses }) => addresses.includes(from));
                if (!peer) return yield* waits(new KnockRefused());
                // As no link is made (`admits`).
                if ((yield* Effect.result(admits))._tag === "Failure")
                  return yield* waits(new KnockRefused());
                // Named on the card as Tailscale names that address, which the
                // asker can't choose, beside the name it gives itself.
                const answered = yield* approves({
                  name,
                  code,
                  computer,
                  machine: machineName(peer),
                }).pipe(Effect.timeoutOption(PAIRING_ASK));
                if (Option.isNone(answered)) return yield* waits(new KnockUnanswered());
                if (!answered.value) return yield* waits(new KnockRefused());
              }).pipe(Effect.onInterrupt(() => wait));
              return { device: yield* save(record), token: own.token };
            }).pipe(Effect.ensuring(Ref.set(knocking, false)));
          }),
          linkShown: Effect.gen(function* () {
            for (const shown of (yield* Ref.get(sheets)).values()) if (shown.size > 0) return true;
            const good = yield* Ref.get(link);
            return (
              good?.shown === true && (yield* Clock.currentTimeMillis) - good.made < PAIRING_LINK_MS
            );
          }),
          sheet: (connection, sheet, shows) =>
            Effect.uninterruptible(
              Effect.gen(function* () {
                const before = (yield* Ref.get(sheets)).get(connection.id);
                const after = new Set(before);
                if (shows) after.add(sheet);
                else after.delete(sheet);
                yield* sheetsOf(connection.id, after);
                if (shows) yield* showingTo.tell();
                // Never left showing with nobody showing it: its connection's
                // end takes all its sheets, at once if it already ended.
                if (!before)
                  yield* Scope.addFinalizer(connection.scope, sheetsOf(connection.id, undefined));
              }),
            ),
          hideLink: (connection) => hide(connection.id),
          endLink: Effect.flatMap(
            Ref.modify(link, (good) =>
              good !== undefined && !good.ends ? [good, undefined] : [undefined, good],
            ),
            (ended) => gone(ended, "closed"),
          ),
          linkLeft: keptLeft,
          kept: keptTo.heard,
          showing: showingTo.heard,
          isLink: (token) => {
            const good = Ref.getUnsafe(link);
            const given = hashOf(token);
            return (
              good !== undefined &&
              given !== undefined &&
              clock.currentTimeMillisUnsafe() - good.made < PAIRING_LINK_MS &&
              timingSafeEqual(given, good.hash)
            );
          },
          whose: (token) => {
            const hash = hashOf(token)?.toString("hex");
            const found = hash && Ref.getUnsafe(held).find((each) => each.tokenHash === hash);
            if (!found) return undefined;
            // Unused for 400 days: refused now, unpaired as the list is next read.
            return unused(found, clock.currentTimeMillisUnsafe()) ? undefined : deviceOf(found);
          },
          // Finished once begun, in this owner's scope, whatever ends the
          // asker: a device unpairing itself is closed as its listeners hear
          // it, and its write must still be made. The asker may stop
          // waiting for the answer.
          unpair: (id: string) =>
            Effect.forkIn(
              unpairing((each) => each.id === id),
              own,
            ).pipe(Effect.flatMap(Fiber.join), Effect.asVoid),
          unpairOthers: (keep, ids) =>
            Effect.forkIn(
              unpairing((each) => each.id !== keep && ids.includes(each.id)),
              own,
            ).pipe(Effect.flatMap(Fiber.join)),
          rename: Effect.fn("Devices.rename")(function* (id: string, name: string) {
            const trimmed = [...name.trim()].slice(0, DEVICE_NAME_MAX).join("");
            if (!trimmed) return yield* new DeviceNameEmpty();
            if (!isOneLineName(trimmed)) return yield* new DeviceNameNotOneLine();
            const named = (all: readonly DeviceRecord[]) =>
              all.map((each) => (each.id === id ? { ...each, name: trimmed } : each));
            const wrote = yield* changes(
              Effect.gen(function* () {
                const all = yield* Ref.get(held);
                if (!all.some((each) => each.id === id && each.name !== trimmed)) return false;
                yield* write(named(all));
                // Named in what is held now: a device unpaired during the write stays out.
                yield* Ref.update(held, named);
                return true;
              }),
            );
            if (wrote) yield* tellChanged;
          }),
        });
      }),
    );

  static readonly layer = Devices.layerWith(tailscale);
}
