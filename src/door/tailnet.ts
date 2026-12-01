// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/tailscale/src/tailscale.ts
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { isIP } from "node:net";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { FUNNEL_ON, REFUSED, stepLine } from "../contract/devices-reach.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ReachStep } from "../sdk/devices.ts";
import { shellWord } from "../shell-word.ts";

/** No `tailscale` program on the PATH, nor, on a Mac, in Tailscale's app;
 * or one that can't run. */
export class TailscaleMissing extends matterFailure<TailscaleMissing>()("TAILSCALE_MISSING", {
  message: stepLine("install", "computer"),
}) {}
/** Tailscale is there, but not running, or signed out. */
class TailscaleOff extends matterFailure<TailscaleOff>()("TAILSCALE_OFF", {
  message: stepLine("signIn", "computer"),
}) {}
/** The person's Tailscale network gives this computer no HTTPS name:
 * MagicDNS or HTTPS certificates are off for it. */
class TailnetHttpsOff extends matterFailure<TailnetHttpsOff>()("TAILNET_HTTPS_OFF", {
  message: stepLine("https", "computer"),
}) {}
/** Tailscale didn't answer in time, or answered what isn't its status. Its
 * report says which; nothing Tailscale printed is in it, which may hold a
 * key or a machine's name. */
class TailscaleUnanswered extends matterFailure<TailscaleUnanswered>()("TAILSCALE_UNANSWERED", {
  fields: { report: Schema.String },
  message: stepLine("restart", "computer"),
}) {}
/** Tailscale didn't turn Serve's forward of Matter's address: it exited with
 * an error (on Linux it needs operator rights), didn't finish by `SERVE_MS`,
 * or isn't there. Nothing Tailscale printed is in it, which may hold a
 * machine's name. */
export class TailscaleRefused extends matterFailure<TailscaleRefused>()("TAILSCALE_REFUSED", {
  message: REFUSED,
}) {}
/** Serve sends Matter's address to another Matter on this computer, or
 * another program, or does what Matter can't read with it: a link would
 * reach that, so none is made. */
export class TailscaleTaken extends matterFailure<TailscaleTaken>()("TAILSCALE_TAKEN", {
  message:
    "Matter's address on your Tailscale network is set up for something else on this computer.",
  guidance: "Settings → Connections says what, and how to free it.",
}) {}
/** Tailscale Funnel is on for Matter's address: a link would pair from the
 * internet, so none is made. */
export class TailscaleFunnelOn extends matterFailure<TailscaleFunnelOn>()("TAILSCALE_FUNNEL_ON", {
  message: FUNNEL_ON,
  guidance: "Turn it off in a terminal on the computer: Settings → Connections shows the command.",
}) {}
export type TailnetFailure =
  | TailscaleMissing
  | TailscaleOff
  | TailnetHttpsOff
  | TailscaleUnanswered;

/** The step a failure to read this computer's name asks of the person. */
export const stepOf = (failure: TailnetFailure): ReachStep => {
  switch (failure._tag) {
    case "TAILSCALE_MISSING":
      return "install";
    case "TAILSCALE_OFF":
      return "signIn";
    case "TAILNET_HTTPS_OFF":
      return "https";
    case "TAILSCALE_UNANSWERED":
      return "restart";
  }
};

/** What Matter reads of `tailscale status --json`; the rest is Tailscale's:
 * this computer's name, its capabilities, its owner and its ACL tags, and
 * of each other computer (`PeerStatus`), its name, its addresses, whether
 * it is online, its owner, its tags and whether it was shared in from
 * another network. */
const statusSchema = Schema.Struct({
  BackendState: Schema.String,
  Self: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        DNSName: Schema.optional(Schema.String),
        CapMap: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
        UserID: Schema.optional(Schema.Number),
        Tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
      }),
    ),
  ),
  Peer: Schema.optional(
    Schema.NullOr(
      Schema.Record(
        Schema.String,
        Schema.Struct({
          DNSName: Schema.optional(Schema.String),
          TailscaleIPs: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
          Online: Schema.optional(Schema.Boolean),
          UserID: Schema.optional(Schema.Number),
          ShareeNode: Schema.optional(Schema.Boolean),
          Tags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
        }),
      ),
    ),
  ),
});
const decodeStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(statusSchema));

/**
 * This computer's name on its tailnet, from what `tailscale status --json`
 * printed, without its final dot. A name needs Tailscale running and
 * signed in, a DNS name, and the `https` capability, which the tailnet
 * grants once HTTPS certificates are on; a CLI that reports no capabilities
 * at all is let through, as one too old to say.
 */
export const tailnetName = (printed: string) =>
  Effect.gen(function* () {
    const status = yield* decodeStatus(printed).pipe(
      Effect.mapError(
        () => new TailscaleUnanswered({ report: "tailscale status printed what isn't its status" }),
      ),
    );
    if (status.BackendState !== "Running") return yield* new TailscaleOff();
    const name = status.Self?.DNSName?.trim().replace(/\.$/u, "");
    const capabilities = status.Self?.CapMap;
    if (!name || (capabilities && !Object.hasOwn(capabilities, "https")))
      return yield* new TailnetHttpsOff();
    return name;
  });

/** Another computer of the person's own on their Tailscale network: its
 * name there, without its final dot, and its Tailscale addresses. */
export interface Peer {
  readonly name: string;
  readonly addresses: readonly string[];
}

/**
 * The person's own other computers online now, from what `tailscale status
 * --json` printed: each peer that is online, has a name, belongs to the
 * same user as this computer, and wasn't shared in from another network.
 * A tagged computer (any `Tags`) is nobody's: Tailscale's `UserID` of one
 * doesn't name who it runs as (`tailcfg.Node.User`), and Tailscale's own
 * client tells tagged devices apart before it compares users. So a tagged
 * peer is never the person's own, and this computer, tagged or with no
 * owner said, has none.
 */
export const ownPeers = (printed: string) =>
  Effect.gen(function* () {
    const status = yield* decodeStatus(printed).pipe(
      Effect.mapError(
        () => new TailscaleUnanswered({ report: "tailscale status printed what isn't its status" }),
      ),
    );
    if (status.BackendState !== "Running") return yield* new TailscaleOff();
    const tagged = (tags: readonly string[] | null | undefined) => (tags?.length ?? 0) > 0;
    const owner = status.Self?.UserID;
    if (owner === undefined || tagged(status.Self?.Tags)) return [];
    return Object.values(status.Peer ?? {}).flatMap((peer): Peer[] => {
      const name = peer.DNSName?.trim().replace(/\.$/u, "");
      return peer.Online === true &&
        peer.UserID === owner &&
        peer.ShareeNode !== true &&
        !tagged(peer.Tags) &&
        name
        ? [{ name, addresses: peer.TailscaleIPs ?? [] }]
        : [];
    });
  });

/** A computer's machine name on the person's Tailscale network: the first
 * label of its name there, or an address whole. */
export const machineName = ({ name }: Peer): string =>
  isIP(name) ? name : (name.split(".")[0] ?? name);

/** How long `tailscale status` may take: it has been measured at up to
 * 2.6 s on Windows. It bounds what the person waits for after Pair a phone. */
const STATUS_MS = 5_000;
/** How long a turn of Serve may take, as T3 Code allows it. */
const SERVE_MS = 10_000;
/** Far above any status's size; it bounds what Matter holds of one. */
const STATUS_MAX_BYTES = 4 * 1024 * 1024;
/** Tailscale's own program in its Mac app, for a Mac with none on the PATH. */
const MAC_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/** Why a run of Tailscale's program printed nothing to read: it isn't
 * there or can't run (`missing`), it didn't finish by `STATUS_MS`, or it
 * failed, as it does while its daemon doesn't answer. */
type NotPrinted = "missing" | "unfinished" | "failed";

/** How a program that isn't there or can't run fails: the system's words for
 * it, and a shell's exit codes for it. */
const CANT_RUN: readonly unknown[] = ["ENOENT", "EACCES", "ENOEXEC", 126, 127];

/** What one run of `program` with `args` printed. A short helper, ended at
 * `ms`. A shell's 126 and 127 are a program that can't run. */
const ran = (program: string, args: readonly string[], ms = STATUS_MS) =>
  Effect.callback<string, NotPrinted>((resume, signal) => {
    execFile(
      program,
      args,
      { timeout: ms, maxBuffer: STATUS_MAX_BYTES, windowsHide: true, signal },
      (error, printed) => {
        if (!error) return resume(Effect.succeed(printed));
        // A system error's name, or the exit code of a program that ran.
        const code: unknown = (error as { readonly code?: unknown }).code;
        if (CANT_RUN.includes(code)) return resume(Effect.fail("missing"));
        resume(Effect.fail(error.killed ? "unfinished" : "failed"));
      },
    );
  });

/** Whether `file` is a program this account may run. */
const runnable = (file: string) =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );

/** Tailscale's program, as Matter and a shell start it: by its name when the
 * PATH has it; on a Mac with none there, its app's own; or none. */
export const tailscaleProgram = (
  path: string = process.env.PATH ?? "",
  platform: NodeJS.Platform = process.platform,
): Effect.Effect<string | undefined> =>
  Effect.promise(async () => {
    const name = platform === "win32" ? "tailscale.exe" : "tailscale";
    for (const folder of path.split(delimiter).filter(Boolean))
      if (await runnable(join(folder, name))) return "tailscale";
    return platform === "darwin" && (await runnable(MAC_APP)) ? MAC_APP : undefined;
  });

/** The words of the run of Tailscale that turns Serve's forward of Matter's
 * `address` port on the tailnet to its `door` port on or off. Off names the
 * root path: with none, Tailscale removes every handler on the port and
 * answers its own question with yes. */
const serveArgs = (on: boolean, address: number, door: number): readonly string[] =>
  on
    ? ["serve", "--bg", `--https=${address}`, `http://127.0.0.1:${door}`]
    : ["serve", `--https=${address}`, "--set-path=/", "off"];

/** The command that turns Funnel off for Matter's `address` port, for a
 * terminal, as `serveCommand` writes its words. */
export const funnelOffCommand = (
  program: string | undefined,
  address: number,
  platform: NodeJS.Platform = process.platform,
): string =>
  [program ?? "tailscale", "funnel", `--https=${address}`, "off"]
    .map((word) => shellWord(word, platform))
    .join(" ");

/** The command that turns Serve's forward on or off, for a terminal: with
 * the program found (`tailscaleProgram`), or plain `tailscale` when none is,
 * each word as `platform`'s shell takes it. */
export const serveCommand = (
  program: string | undefined,
  on: boolean,
  address: number,
  door: number,
  platform: NodeJS.Platform = process.platform,
): string =>
  [program ?? "tailscale", ...serveArgs(on, address, door)]
    .map((word) => shellWord(word, platform))
    .join(" ");

/** What one bounded run of `tailscale status --json` printed. */
const readStatus: Effect.Effect<string, TailnetFailure> = Effect.gen(function* () {
  const program = yield* tailscaleProgram();
  if (program === undefined) return yield* new TailscaleMissing();
  return yield* ran(program, ["status", "--json"]).pipe(
    Effect.mapError((why) =>
      why === "missing"
        ? new TailscaleMissing()
        : why === "unfinished"
          ? new TailscaleUnanswered({ report: "tailscale status didn't finish" })
          : // It prints its status only once its daemon answers.
            new TailscaleOff(),
    ),
  );
});

/** This computer's name on its tailnet, from one bounded run of Tailscale. */
export const readTailnetName: Effect.Effect<string, TailnetFailure> = Effect.flatMap(
  readStatus,
  tailnetName,
);

/** One site of Serve's: what each path on it forwards to. */
const serveSiteSchema = Schema.Struct({
  Handlers: Schema.optional(
    Schema.NullOr(
      Schema.Record(Schema.String, Schema.Struct({ Proxy: Schema.optional(Schema.String) })),
    ),
  ),
});
/** What Serve forwards, as Tailscale keeps it (`ipn.ServeConfig`): what
 * each port does over TCP (a plain forward of the port, `TCPForward`, is no
 * site's), its sites by `host:port`, and which of those Funnel opens to the
 * internet (`AllowFunnel`, by the same `host:port`); the rest is Tailscale's. */
const serveConfigSchema = Schema.Struct({
  TCP: Schema.optional(
    Schema.NullOr(
      Schema.Record(Schema.String, Schema.Struct({ TCPForward: Schema.optional(Schema.String) })),
    ),
  ),
  Web: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, serveSiteSchema))),
  AllowFunnel: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Boolean))),
});
/** What `tailscale serve status --json` prints: `null` with nothing served,
 * else what `--bg` keeps, and what each `tailscale serve` still running in
 * a terminal forwards (`Foreground`, by session). */
const serveStatusSchema = Schema.NullOr(
  Schema.Struct({
    ...serveConfigSchema.fields,
    Foreground: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, serveConfigSchema))),
  }),
);
const decodeServeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(serveStatusSchema));

/** A port on this computer that Serve forwards to: `localhost` where the
 * forward is written so, which either loopback address may answer. */
export interface LocalPort {
  readonly port: number;
  readonly localhost?: true;
}

/** The port on this computer a site's `Proxy` reaches: as Tailscale keeps
 * one, a URL, or a bare port it reads as 127.0.0.1's; none for any other. */
const localPort = (proxy: string): LocalPort | undefined => {
  const url = /^\d+$/u.test(proxy) ? `http://127.0.0.1:${proxy}` : proxy;
  const found = /^http:\/\/(127\.0\.0\.1|localhost):(\d+)\/?$/u.exec(url);
  if (!found) return undefined;
  return { port: Number(found[2]), ...(found[1] === "localhost" ? { localhost: true } : {}) };
};
/** Whether a site's `Proxy` reaches the door's port on this computer. */
const reachesDoor = (proxy: string, door: number) => localPort(proxy)?.port === door;

/** Whether a `host:port` of Serve's is on `port`. */
const onPort = (site: string, port: number) =>
  Number(site.slice(site.lastIndexOf(":") + 1)) === port;

/** What Serve does with Matter's address: whether it forwards it to the
 * door, whether it forwards it somewhere else on this computer, and whether
 * Funnel opens it to the internet. */
export interface Served {
  readonly forwards: boolean;
  /** Serve sends the address's root elsewhere than this home's door or the
   * door it moved from: to `port` on this computer, written to `localhost`
   * or not, or `unknown`, anything
   * but a forward to a port here (another host, a file, text, a plain TCP
   * forward of the port), which Matter never reads as nobody's. Serve says
   * where, never what listens there. */
  readonly taken: false | LocalPort | "unknown";
  /** The HTTPS port Funnel opens Matter on to the internet, or false. */
  readonly funnel: number | false;
}

/**
 * What `tailscale serve status --json` printed does with Matter's `address`
 * port: it forwards it when some site on that port sends its root to the
 * door, kept by `--bg` or served from a terminal; Funnel is on for Matter
 * when `AllowFunnel` says so of a site on that port or of any site that
 * sends a path to the door (Funnel has ports of its own, 443 among them). Nothing served is neither.
 * None when what it printed can't be read: unknown, which is never the same
 * as off. The address is taken where a site on its port sends its root
 * anywhere but the door, or `before`, the door this home listened at
 * before it moved, whose stale forward is this home's to replace; taken by
 * what Matter can't read where that root does anything but forward to a
 * port here, or the port is a plain TCP forward.
 */
export const servesMatter = (
  printed: string,
  address: number,
  door: number,
  before?: number,
): Served | undefined => {
  const read = decodeServeStatus(printed);
  if (Option.isNone(read)) return undefined;
  const status = read.value;
  if (!status) return { forwards: false, taken: false, funnel: false };
  const configs = [status, ...Object.values(status.Foreground ?? {})];
  /** What each site on the address's port does with its root: the port
   * here it is sent to, or none for anything else it does. */
  const roots = configs.flatMap((config) =>
    Object.entries(config.Web ?? {}).flatMap(([site, { Handlers }]) => {
      const root = Handlers?.["/"];
      if (!onPort(site, address) || root === undefined) return [];
      return [root.Proxy === undefined ? undefined : localPort(root.Proxy)];
    }),
  );
  const ours = (local: LocalPort) =>
    local.port === door || (before !== undefined && local.port === before);
  const plainForward = configs.some(
    (config) => config.TCP?.[String(address)]?.TCPForward !== undefined,
  );
  const unknown = plainForward || roots.some((local) => local === undefined);
  const elsewhere = roots.find((local) => local !== undefined && !ours(local));
  return {
    forwards: roots.some((local) => local?.port === door),
    taken: unknown ? "unknown" : (elsewhere ?? false),
    funnel:
      configs
        .flatMap((config) =>
          Object.entries(config.AllowFunnel ?? {}).flatMap(([site, on]) => {
            if (!on) return [];
            // Funnel takes few ports of its own (443 among them), never one
            // Matter picks: what matters is whether its site reaches the door.
            const reaches = Object.values(config.Web?.[site]?.Handlers ?? {}).some(
              ({ Proxy: to }) => to !== undefined && reachesDoor(to, door),
            );
            return onPort(site, address) || reaches
              ? [Number(site.slice(site.lastIndexOf(":") + 1))]
              : [];
          }),
        )
        .find(Number.isInteger) ?? false,
  };
};

/** What Serve does with Matter's `address` port, from one bounded run of
 * Tailscale. A run that fails or prints what can't be read fails as
 * Tailscale not answering: the page then never says "off" of a forward it
 * couldn't see. */
const readServing = (
  address: number,
  door: number,
  before?: number,
): Effect.Effect<Served, TailscaleUnanswered> =>
  Effect.gen(function* () {
    const program = yield* tailscaleProgram();
    if (program === undefined) return { forwards: false, taken: false, funnel: false };
    const printed = yield* ran(program, ["serve", "status", "--json"]).pipe(
      Effect.mapError(
        () => new TailscaleUnanswered({ report: "tailscale serve status didn't answer" }),
      ),
    );
    const serving = servesMatter(printed, address, door, before);
    if (serving === undefined)
      return yield* new TailscaleUnanswered({
        report: "tailscale serve status printed what isn't its status",
      });
    return serving;
  });

/** Turns Serve's forward of Matter's `address` to its `door` on or off, by
 * one bounded run of Tailscale. */
const turnServe = (
  on: boolean,
  address: number,
  door: number,
): Effect.Effect<void, TailscaleRefused> =>
  Effect.gen(function* () {
    const program = yield* tailscaleProgram();
    if (program === undefined) return yield* new TailscaleRefused();
    yield* ran(program, serveArgs(on, address, door), SERVE_MS).pipe(
      Effect.mapError(() => new TailscaleRefused()),
    );
  });

/** What Matter asks of Tailscale: this computer's name on the person's
 * Tailscale network, the person's own other computers online on it, what
 * Serve does with Matter's address, and turning that forward on or off, as
 * the person's switch says. */
export interface Tailscale {
  readonly name: Effect.Effect<string, TailnetFailure>;
  readonly peers: Effect.Effect<readonly Peer[], TailnetFailure>;
  /** With `before`, the door this home listened at before it moved. */
  readonly serving: (
    address: number,
    door: number,
    before?: number,
  ) => Effect.Effect<Served, TailnetFailure>;
  readonly serve: (
    on: boolean,
    address: number,
    door: number,
  ) => Effect.Effect<void, TailscaleRefused>;
}

/** This computer's own Tailscale. */
export const tailscale: Tailscale = {
  name: readTailnetName,
  peers: Effect.flatMap(readStatus, ownPeers),
  serving: readServing,
  serve: turnServe,
};
