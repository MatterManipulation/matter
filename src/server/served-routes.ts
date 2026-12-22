import { randomInt, timingSafeEqual } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import {
  COMPUTER_ASKED_MAX_BYTES,
  COMPUTER_HELPERS_PATH,
  COMPUTER_TOOL_PATH,
} from "../contract/computer-agents.ts";
import {
  computerHelpersAskedSchema,
  computerToolAskedSchema,
} from "../contract/computer-agents-schema.ts";
import {
  ADD_BACK_MAX_BYTES,
  COMPUTER_ADD_BACK_PATH,
  COMPUTER_PAGE_BUNDLE_PATH,
  COMPUTER_PAGE_PATH,
  COMPUTER_PATH,
  COMPUTER_SKILLS_SYNC_ITEM_PATH,
  COMPUTER_SKILLS_SYNC_MANIFEST_PATH,
  COMPUTER_TICKET_PATH,
  COMPUTER_UNPAIR_PATH,
  COMPUTER_UPDATE_PATH,
  type ComputerPage,
  type ComputerSaid,
  computerAt,
  NOT_PAIRED_HEADER,
  PAGE_BUNDLE_MAX_BYTES,
  PAIR_PATH,
} from "../contract/computer-paths.ts";
import { type Computer, shownDeviceName } from "../contract/computers.ts";
import { type Asked, askedOf } from "../contract/kept-file.ts";
import {
  APP_ORIGINS,
  ORIGINS,
  type Origins,
  originsAt,
  type PageListed,
  pageBundle,
  pageFile,
  pageListings,
  type ServedOrigin,
} from "../contract/page-files.ts";
import {
  fileResponse,
  keptFile,
  type Spanned,
  servedFile,
  spannedOf,
} from "../contract/served-file.ts";
import {
  SKILLS_SYNC_LIMITS,
  SKILLS_SYNC_PROTOCOL,
  syncManifestRequestSchema,
} from "../contract/skills-sync.ts";
import { abandoned } from "../door/abandoned.ts";
import type { DeviceTickets, Ticketed } from "../door/device-tickets.ts";
import { type ApprovesKnock, type Device, Devices } from "../door/devices.ts";
import { pairLinkOpened, pairPosted } from "../door/pair-page.ts";
import { CLOSED, pairedBy, sessionCookie } from "../door/session.ts";
import { bearer, type StartSecret } from "../door/start-secret.ts";
import { PLATFORM, ThisComputer } from "../home/computer.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { packageFileOf } from "../quark-host/state.ts";
import { DATE_VERSION } from "../sdk/date-version.ts";
import { diskPathOf } from "../sdk/disk.ts";
import { Updates } from "../updates/updates.ts";
import { Attachments } from "./attachments.ts";
import { ComputerAgents } from "./computer-agents.ts";
import { addBackSchema, Computers } from "./computers.ts";
import { diskFile } from "./disk-file.ts";
import { AppDocuments } from "./mcp-apps.ts";
import { RemoteUpdate } from "./remote-update.ts";
import { ServedPackages } from "./served-packages.ts";
import { SkillsSync } from "./skills-sync.ts";

/** What answers one request, at the path it asks inside the origin it came
 * to, under the origins it came from. */
type Served = (request: Request, at: At, origins: Origins) => Promise<Response>;

/** Where a request is inside Matter's one origin: which of the three it
 * asks, and its path and query there. */
interface At {
  readonly origin: ServedOrigin;
  readonly url: URL;
}

const notFound = () => new Response(null, { status: 404 });
/** Matter's own word that the device asking isn't paired here: the one
 * answer another computer reads as unpaired (`NOT_PAIRED_HEADER`). */
const notPaired = () => new Response(null, { status: 404, headers: { [NOT_PAIRED_HEADER]: "1" } });
/** What a device is answered while Remote access is off: a computer away,
 * which it tries again, never one unpaired. */
const closedAnswer = () =>
  new Response(null, { status: 503, headers: { "cache-control": "no-store" } });

/** Whether a request is a browser opening a page, as its fetch metadata
 * says. */
const opensPage = (request: Request) =>
  request.method === "GET" &&
  request.headers.get("sec-fetch-mode") === "navigate" &&
  request.headers.get("sec-fetch-dest") === "document";

/** Where an attachment's copy is, at the page's origin: its ID, then its name. */
const ATTACHED = /^\/attachments\/([^/]+)\/([^/]+)$/;

/** What a device is sent of the person's own: a file from the disk, or an
 * attachment's copy. A phone keeps no copy of it, so none outlives its
 * unpairing or its loss. */
const personal = ({ origin, url }: At) =>
  origin === "files" || (origin === "matter" && ATTACHED.test(url.pathname));
const unkept = (response: Response) => {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, headers });
};

/** Kept a year and never asked for again: a revision's files never change. */
const KEPT_FOR_GOOD = "max-age=31536000, immutable";

/** An attachment's copy is a file anyone could have sent: it shows as an
 * origin of its own, running nothing as Matter's, and is never sniffed into
 * a type its name doesn't say. The page draws only pictures of them, in an
 * `<img>`, which neither header changes. */
const ATTACHMENT_POLICY = "sandbox";

/** Whether a request carries `secret` as its bearer token: the shell's. Its
 * peer's address proves nothing. */
const carries = (request: Request, secret: StartSecret["Service"]) => {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(bearer(secret));
  return given.length === expected.length && timingSafeEqual(given, expected);
};

/** Who a request at the listener is, decided before anything is served:
 * the shell's (the start-up secret), a pairing's, which is public, or a
 * paired device's (`pairedBy`), at the origin it paired at, `closed` while
 * Remote access is off. None is answered the empty 404 a path that isn't
 * there gets, with Matter's word that it isn't paired. */
type Asker =
  | { readonly kind: "shell" }
  | { readonly kind: "pair" }
  | { readonly kind: "closed" }
  | { readonly kind: "device"; readonly device: Device; readonly token: string };

const askerOf = (
  request: Request,
  url: URL,
  secret: StartSecret["Service"],
  devices: Devices["Service"],
): Asker | undefined => {
  if (carries(request, secret)) return { kind: "shell" };
  if (url.pathname === PAIR_PATH) return { kind: "pair" };
  const paired = pairedBy(request.headers, devices);
  if (paired === CLOSED) return { kind: "closed" };
  return paired && { kind: "device", ...paired };
};

/** One origin, by path: files under `/files/`, app documents under
 * `/mcp-apps/`, and everything else Matter's page's. */
const atOf = (url: URL): At => {
  const [, first, ...rest] = url.pathname.split("/");
  const origin = ORIGINS.find((name) => name !== "matter" && name === first);
  return origin
    ? { origin, url: new URL(`/${rest.join("/")}${url.search}`, url) }
    : { origin: "matter", url };
};

/** What answers a program's own request: JSON, private to it. */
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

/** What a press asks, as it must be: two releases. */
const decodeAsked = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      from: Schema.String.check(Schema.isPattern(DATE_VERSION)),
      to: Schema.String.check(Schema.isPattern(DATE_VERSION)),
    }),
  ),
  { onExcessProperty: "error" },
);
/** The most a press's body holds: two versions. */
const ASKED_MAX_BYTES = 256;

/** Another computer's press, read whole up to its bound: refused 400 when it
 * isn't one. */
const pressed = (request: Request, remote: RemoteUpdate["Service"], devices: Devices["Service"]) =>
  Effect.gen(function* () {
    const text = yield* bodyWithin(request, ASKED_MAX_BYTES);
    const asked = text === undefined ? Option.none() : decodeAsked(text);
    if (Option.isNone(asked)) return new Response(null, { status: 400 });
    const answer = yield* remote.press(
      asked.value,
      Effect.sync(() => {
        const paired = pairedBy(request.headers, devices);
        return paired === CLOSED ? "closed" : paired ? "paired" : "unpaired";
      }),
    );
    if (answer === "unpaired") return notPaired();
    return answer === "closed" ? closedAnswer() : json(answer);
  });

const decodeToolAsked = Schema.decodeUnknownOption(Schema.fromJsonString(computerToolAskedSchema), {
  onExcessProperty: "error",
});
const decodeHelpersAsked = Schema.decodeUnknownOption(
  Schema.fromJsonString(computerHelpersAskedSchema),
  { onExcessProperty: "error" },
);

/** A request's raw bytes, read whole up to `most` bytes: none past it or cut
 * short, which changes nothing. */
const bytesWithin = (request: Request, most: number) =>
  Effect.promise(async () => {
    if (!request.body) return undefined;
    const reader = request.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > most) return undefined;
        parts.push(value);
      }
    } catch {
      return undefined;
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(parts);
  });

/** A request's body, read whole up to `most` bytes: none past it, or cut
 * short, which changes nothing. */
const bodyWithin = (request: Request, most: number) =>
  Effect.map(bytesWithin(request, most), (bytes) => bytes?.toString("utf8"));

/** The build a body says it was asked from, read before the rest of it:
 * another build's request may differ in every other field. */
const buildOf = (text: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed &&
      typeof parsed === "object" &&
      "build" in parsed &&
      typeof parsed.build === "string"
      ? parsed.build
      : undefined;
  } catch {
    return undefined;
  }
};

/** Another computer's call for its agents (`computer-agents.ts`), read
 * whole and decoded before anything of it is done: 409 for one asked from
 * another build, compared before its other fields are decoded, so the
 * asker hears it needs an update; 400 for one this release doesn't read,
 * 404 once the asking device is unpaired. */
const agentsAsked = <A>(
  request: Request,
  paired: Ticketed,
  devices: Devices["Service"],
  decode: (text: string) => Option.Option<A>,
  answer: (
    asked: A,
    still: Effect.Effect<boolean>,
  ) => Effect.Effect<object | "unpaired" | "outdated" | "failed">,
) =>
  Effect.gen(function* () {
    const text = yield* bodyWithin(request, COMPUTER_ASKED_MAX_BYTES);
    const build = text === undefined ? undefined : buildOf(text);
    const other = build !== undefined && build !== __MATTER_BUILD__;
    const asked = text === undefined || other ? Option.none() : decode(text);
    if (Option.isNone(asked) && !other) return new Response(null, { status: 400 });
    // The same device, by its session: never by what it says; asked again
    // once its body is read, before anything is done for it. Remote access
    // switched off meanwhile lets it out as away (503), never as unpaired:
    // nothing it started is closed for that.
    const now = () => {
      const at = pairedBy(request.headers, devices);
      return at === CLOSED ? CLOSED : at?.device.id === paired.device.id;
    };
    const still = Effect.sync(() => now() !== false);
    const away = () =>
      new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
    if (now() === CLOSED) return away();
    if (!now()) return notPaired();
    if (Option.isNone(asked)) return new Response(null, { status: 409 });
    const said = yield* answer(asked.value, still);
    if (now() === CLOSED) return away();
    if (said === "unpaired") return notPaired();
    if (said === "outdated") return new Response(null, { status: 409 });
    if (said === "failed") return new Response(null, { status: 500 });
    return json(said);
  });

const decodeAddBack = Schema.decodeUnknownOption(Schema.fromJsonString(addBackSchema), {
  onExcessProperty: "error",
});

/** The computer that asks, by a session it paired here, hands this one its
 * own one-use link: this computer adds it with that link, as Add a computer
 * does, showing a code nobody compares (that computer's link lets in only
 * this one's ID, and the person's press there was the yes). It adds back
 * only the computer that asks: the device is its session's, never the
 * body's, and must carry a computer's ID (a phone's carries none: 403); the
 * link must reach a computer that says that same ID, else nothing is kept
 * (`add`'s `expects`). That ID is self-said at pairing, as a device's name
 * is: the check proves the link is of the computer that device says it is,
 * not that the device is that computer, which only its session's pairing at
 * the person's yes does. It lives as long as that session: a device let
 * out while its body is read or its add runs ends the add and keeps
 * nothing, answered not paired where it was unpaired and away (503) where
 * Remote access was turned off, which unpairs nothing. 204 once added, 400
 * for a body that isn't one link, 500 for an add that failed; the link
 * reaches no log. */
const addBack = (
  request: Request,
  computers: Computers["Service"],
  devices: Devices["Service"],
  asker: Device,
) =>
  Effect.gen(function* () {
    if (asker.computer === undefined) return new Response(null, { status: 403 });
    // The same device, by its session, with Remote access on: asked again
    // once its body is read, and just before the computer is kept.
    const still = Effect.sync(() => {
      const at = pairedBy(request.headers, devices);
      return at !== CLOSED && at?.device.id === asker.id;
    });
    // Let out: away while Remote access is off, as every route says it.
    const letOut = () =>
      pairedBy(request.headers, devices) === CLOSED ? closedAnswer() : notPaired();
    const text = yield* bodyWithin(request, ADD_BACK_MAX_BYTES);
    const asked = text === undefined ? Option.none() : decodeAddBack(text);
    if (Option.isNone(asked)) return new Response(null, { status: 400 });
    // Let out meanwhile (unpaired, or Remote access off): the add ends there.
    const out = yield* Deferred.make<void>();
    yield* devices.unpaired((id) => {
      if (id === asker.id) Deferred.doneUnsafe(out, Effect.void);
    });
    yield* devices.off(() => Deferred.doneUnsafe(out, Effect.void));
    if (!(yield* still)) return letOut();
    const code = String(randomInt(10_000)).padStart(4, "0");
    const expects = { id: asker.computer, name: shownDeviceName(asker), still };
    const ended = yield* Effect.raceFirst(
      Effect.match(computers.add(asked.value.link, code, null, null, expects), {
        onSuccess: () => "added" as const,
        onFailure: () => "failed" as const,
      }),
      Effect.as(Deferred.await(out), "out" as const),
    );
    if (ended === "out" || !(yield* still)) return letOut();
    return new Response(null, { status: ended === "added" ? 204 : 500 });
  }).pipe(Effect.scoped);

const decodePageBundle = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      page: Schema.String,
      files: Schema.Array(Schema.String),
    }),
  ),
  { onExcessProperty: "error" },
);

const servePageBundle = (
  request: Request,
  paired: Ticketed,
  uiRoot: string,
  listing: Effect.Effect<PageListed>,
  devices: Devices["Service"],
) =>
  Effect.gen(function* () {
    const text = yield* bodyWithin(request, PAGE_BUNDLE_MAX_BYTES);
    const asked = text === undefined ? Option.none() : decodePageBundle(text);
    const at = pairedBy(request.headers, devices);
    if (at === CLOSED) return closedAnswer();
    if (at?.device.id !== paired.device.id) return notPaired();
    if (Option.isNone(asked)) return new Response(null, { status: 400 });
    return yield* pageBundle(
      uiRoot,
      originsAt(paired.device.origin),
      request.headers.get("accept-encoding"),
      asked.value,
      listing,
      request.signal,
    );
  });

const decodeSkillsSyncManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(syncManifestRequestSchema),
);

/** Reads a sync manifest's `protocol` field before decoding the rest, so a
 * newer release's manifest answers 409 (needs update) rather than 400. */
const syncProtocolOf = (text: string): number | undefined => {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed &&
      typeof parsed === "object" &&
      "protocol" in parsed &&
      typeof parsed.protocol === "number" &&
      Number.isInteger(parsed.protocol)
      ? parsed.protocol
      : undefined;
  } catch {
    return undefined;
  }
};

/** Paired-computer-only gate for skills sync routes: phones and browsers are
 * refused 403, unpaired sessions 404 (`NOT_PAIRED_HEADER`), Remote access off 503. */
const stillPairedComputer = (
  request: Request,
  paired: Ticketed,
  devices: Devices["Service"],
): Response | undefined => {
  if (paired.device.computer === undefined) return new Response(null, { status: 403 });
  const at = pairedBy(request.headers, devices);
  if (at === CLOSED) return closedAnswer();
  if (at?.device.id !== paired.device.id) return notPaired();
  return undefined;
};

const serveSkillsSyncManifest = (
  request: Request,
  paired: Ticketed,
  devices: Devices["Service"],
  skillsSync: SkillsSync["Service"],
) =>
  Effect.gen(function* () {
    const refused = stillPairedComputer(request, paired, devices);
    if (refused) return refused;
    const text = yield* bodyWithin(request, SKILLS_SYNC_LIMITS.maxManifestBodyBytes);
    const afterRead = stillPairedComputer(request, paired, devices);
    if (afterRead) return afterRead;
    if (text === undefined) return new Response(null, { status: 400 });
    const protocol = syncProtocolOf(text);
    if (protocol !== undefined && protocol !== SKILLS_SYNC_PROTOCOL) {
      return new Response(null, { status: 409 });
    }
    const asked = decodeSkillsSyncManifest(text);
    if (
      Option.isNone(asked) ||
      Object.keys(asked.value.items).length > SKILLS_SYNC_LIMITS.maxManifestItems
    ) {
      return new Response(null, { status: 400 });
    }
    const answer = yield* skillsSync.handleManifest(asked.value);
    const afterHandle = stillPairedComputer(request, paired, devices);
    if (afterHandle) return afterHandle;
    if (answer.kind === "unsupported") return new Response(null, { status: 409 });
    if (answer.kind === "unavailable") return new Response(null, { status: 503 });
    return json(answer.response);
  });

const serveSkillsSyncGetItem = (
  request: Request,
  url: URL,
  paired: Ticketed,
  devices: Devices["Service"],
  skillsSync: SkillsSync["Service"],
) =>
  Effect.gen(function* () {
    const refused = stillPairedComputer(request, paired, devices);
    if (refused) return refused;
    const name = url.searchParams.get("name") ?? "";
    const answer = yield* skillsSync.handleGetItem(name);
    const afterHandle = stillPairedComputer(request, paired, devices);
    if (afterHandle) return afterHandle;
    switch (answer.kind) {
      case "badRequest":
        return new Response(null, { status: 400 });
      case "notFound":
        return notFound();
      case "off":
      case "heldBack":
        return new Response(null, { status: 409 });
      case "unavailable":
        return new Response(null, { status: 503 });
      case "ok":
        return new Response(new Uint8Array(answer.gzipped), {
          status: 200,
          headers: {
            "content-type": "application/octet-stream",
            "content-encoding": "gzip",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        });
    }
  });

const serveSkillsSyncPushItem = (
  request: Request,
  paired: Ticketed,
  devices: Devices["Service"],
  skillsSync: SkillsSync["Service"],
) =>
  Effect.gen(function* () {
    const refused = stillPairedComputer(request, paired, devices);
    if (refused) return refused;
    const bytes = yield* bytesWithin(request, SKILLS_SYNC_LIMITS.maxWireItemBytes);
    const afterRead = stillPairedComputer(request, paired, devices);
    if (afterRead) return afterRead;
    if (bytes === undefined || bytes.byteLength === 0) return new Response(null, { status: 400 });
    const encoding = (request.headers.get("content-encoding") ?? "").toLowerCase();
    if (encoding !== "" && encoding !== "gzip") return new Response(null, { status: 400 });
    const answer = yield* skillsSync.handlePushItem(bytes, encoding === "gzip");
    const afterHandle = stillPairedComputer(request, paired, devices);
    if (afterHandle) return afterHandle;
    switch (answer.kind) {
      case "badRequest":
        return new Response(null, { status: 400 });
      case "unavailable":
        return new Response(null, { status: 503 });
      case "failed":
        return new Response(null, { status: 500 });
      case "ok":
        return json(answer.response);
    }
  });

/** What a paired device asks as another computer's Matter or the phone's
 * app does, before its socket: who this computer is and what Matter it runs
 * (`GET COMPUTER_PATH`), answered 503 while a press restarts it; a one-use
 * ticket that opens its socket whatever the handshake's `Origin` (`POST
 * COMPUTER_TICKET_PATH`); its own unpairing (`POST COMPUTER_UNPAIR_PATH`);
 * what an update of it would meet, and a restart into the release it names
 * (`COMPUTER_UPDATE_PATH`, `RemoteUpdate`); a link of its own, to add it back
 * (`POST COMPUTER_ADD_BACK_PATH`, `addBack`); the whole of its page (`GET
 * COMPUTER_PAGE_PATH`); and a streamed bundle of missing page files (`POST
 * COMPUTER_PAGE_BUNDLE_PATH`). None for any other request, which is the
 * page's. */
const askedAsComputer = (
  request: Request,
  url: URL,
  paired: Ticketed,
  uiRoot: string,
  self: Effect.Effect<Computer>,
  tickets: DeviceTickets,
  listing: Effect.Effect<PageListed>,
  updates: Updates["Service"],
  remote: RemoteUpdate["Service"],
  devices: Devices["Service"],
  agents: ComputerAgents["Service"],
  computers: Computers["Service"],
  skillsSync: SkillsSync["Service"] | undefined,
): Effect.Effect<Response> | undefined => {
  const computerSaid = () =>
    Effect.zipWith(
      self,
      updates.view,
      ({ id, name, icon }, { version }): ComputerSaid => ({
        id,
        name,
        icon,
        build: __MATTER_BUILD__,
        version,
        release: updates.release !== undefined,
        platform: PLATFORM,
        you: paired.device.id,
      }),
    );
  if (url.pathname === COMPUTER_PATH && request.method === "GET")
    return remote.restarting()
      ? Effect.succeed(new Response(null, { status: 503 }))
      : Effect.map(computerSaid(), json);
  if (url.pathname === COMPUTER_UPDATE_PATH && request.method === "GET")
    return Effect.map(remote.said, json);
  if (url.pathname === COMPUTER_UPDATE_PATH && request.method === "POST")
    return pressed(request, remote, devices);
  if (url.pathname === COMPUTER_TICKET_PATH && request.method === "POST")
    return remote.restarting()
      ? Effect.succeed(new Response(null, { status: 503 }))
      : Effect.map(computerSaid(), (computer) => json({ ticket: tickets.issue(paired), computer }));
  // The device its session is, never one the request names: its body is
  // never read. Not saved, it stays out only until this Matter starts
  // again, so the asker hears an unknown outcome.
  if (url.pathname === COMPUTER_UNPAIR_PATH && request.method === "POST")
    return Effect.match(devices.unpair(paired.device.id), {
      onSuccess: () => new Response(null, { status: 204 }),
      onFailure: () => new Response(null, { status: 500 }),
    });
  // Restarting, nothing more is taken from it, as who it is answers.
  if (
    (url.pathname === COMPUTER_TOOL_PATH || url.pathname === COMPUTER_HELPERS_PATH) &&
    remote.restarting()
  )
    return Effect.succeed(new Response(null, { status: 503 }));
  if (url.pathname === COMPUTER_TOOL_PATH && request.method === "POST")
    return agentsAsked(request, paired, devices, decodeToolAsked, (asked, still) =>
      agents.tool(paired.device, asked, still).pipe(
        // Its request gone before its answer, the call it runs ends, as a
        // cancelled request's does, until it has become a task: from then
        // the task's own cancel is the way. Nobody reads what this answers.
        Effect.raceFirst(Effect.as(abandoned(request.signal), "failed" as const)),
      ),
    );
  if (url.pathname === COMPUTER_HELPERS_PATH && request.method === "POST")
    return agentsAsked(request, paired, devices, decodeHelpersAsked, (asked, still) =>
      agents
        .follow(paired.device, asked, still)
        .pipe(Effect.raceFirst(Effect.as(abandoned(request.signal), "failed" as const))),
    );
  if (url.pathname === COMPUTER_ADD_BACK_PATH && request.method === "POST")
    return addBack(request, computers, devices, paired.device);
  if (url.pathname === COMPUTER_PAGE_PATH && request.method === "GET")
    return Effect.map(listing, (listed) =>
      json({ build: __MATTER_BUILD__, ...listed } satisfies ComputerPage),
    );
  if (url.pathname === COMPUTER_PAGE_BUNDLE_PATH && request.method === "POST")
    return servePageBundle(request, paired, uiRoot, listing, devices);
  if (
    skillsSync !== undefined &&
    (url.pathname === COMPUTER_SKILLS_SYNC_MANIFEST_PATH ||
      url.pathname === COMPUTER_SKILLS_SYNC_ITEM_PATH) &&
    remote.restarting()
  )
    return Effect.succeed(new Response(null, { status: 503 }));
  if (
    skillsSync !== undefined &&
    url.pathname === COMPUTER_SKILLS_SYNC_MANIFEST_PATH &&
    request.method === "POST"
  )
    return serveSkillsSyncManifest(request, paired, devices, skillsSync);
  if (
    skillsSync !== undefined &&
    url.pathname === COMPUTER_SKILLS_SYNC_ITEM_PATH &&
    request.method === "GET"
  )
    return serveSkillsSyncGetItem(request, url, paired, devices, skillsSync);
  if (
    skillsSync !== undefined &&
    url.pathname === COMPUTER_SKILLS_SYNC_ITEM_PATH &&
    request.method === "POST"
  )
    return serveSkillsSyncPushItem(request, paired, devices, skillsSync);
  return undefined;
};

/**
 * What the listener answers that isn't the door's socket: who asks is
 * decided first (`Asker`), and nothing is read for a request that is no
 * one's. A pairing link and its post are a pairing's; everything else is
 * one origin by path (`atOf`): the page's files, an installed package's at
 * the revision its URL names and an attachment's copy at the root, a file
 * from the disk under `/files/`, and MCP Apps' documents under
 * `/mcp-apps/`. The page's policy and the disk's files' CORS name the
 * origins the asker has: `app://` for the shell, which forwards what its
 * page asks there, and the device's own for a paired browser. A paired
 * device may also ask as another computer's Matter does
 * (`askedAsComputer`), and the shell's request under another computer's
 * segment (`computerAt`) is asked of that computer (`Computers.forward`).
 * Another computer's knock is answered by `knocks`, Matter's card.
 */
export const listenedRoutes = (
  uiRoot: string,
  secret: StartSecret["Service"],
  tickets: DeviceTickets,
  knocks: ApprovesKnock,
) =>
  Effect.gen(function* () {
    const devices = yield* Devices;
    const self = (yield* ThisComputer).now;
    const computers = yield* Computers;
    const updates = yield* Updates;
    const remote = yield* RemoteUpdate;
    const agents = yield* ComputerAgents;
    const skillsSync = yield* Effect.serviceOption(SkillsSync);
    const served = yield* servedRoutes(uiRoot);
    const listing = yield* pageListings(uiRoot);
    const run = yield* FiberSet.makeRuntimePromise<never>();
    return (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const asker = askerOf(request, url, secret, devices);
      if (!asker) return Promise.resolve(notPaired());
      switch (asker.kind) {
        // Remote access is off: whatever it asks, a device is answered as a
        // computer away, which it tries again, never as one unpaired.
        case "closed":
          return Promise.resolve(closedAnswer());
        case "pair":
          if (request.method === "POST") return run(pairPosted(devices, request, knocks));
          return Promise.resolve(
            request.method === "GET" || request.method === "HEAD" ? pairLinkOpened() : notFound(),
          );
        case "shell": {
          const at = atOf(url);
          // Another computer's, which it serves: asked of it, as this one's device.
          const elsewhere = computerAt(at.url.pathname);
          if (elsewhere)
            return computers.forward(elsewhere.computer, request, {
              pathname: `${at.origin === "matter" ? "" : `/${at.origin}`}${elsewhere.path}`,
              search: at.url.search,
            });
          return served(request, at, APP_ORIGINS);
        }
        case "device": {
          const program = askedAsComputer(
            request,
            url,
            asker,
            uiRoot,
            self,
            tickets,
            listing(),
            updates,
            remote,
            devices,
            agents,
            computers,
            Option.getOrUndefined(skillsSync),
          );
          if (program) return run(program);
          const at = atOf(url);
          const answered = served(request, at, originsAt(asker.device.origin)).then((response) =>
            personal(at) ? unkept(response) : response,
          );
          const address = devices.address();
          if (address === undefined || !opensPage(request)) return answered;
          // A pairing never ends by its age while the device is used: each
          // page it opens sets its cookie anew, for its whole life again.
          return answered.then((response) => {
            // Only with a page it was served, new or as it holds it.
            if (!response.ok && response.status !== 304) return response;
            const headers = new Headers(response.headers);
            headers.append("set-cookie", sessionCookie(address, asker.token));
            return new Response(response.body, { status: response.status, headers });
          });
        }
      }
    };
  });

/** What Matter serves, each from its origin, on no transport of its own. */
const servedRoutes = (uiRoot: string) =>
  Effect.gen(function* () {
    const documents = yield* AppDocuments;
    const page = yield* pageRoutes(uiRoot);
    const run = yield* FiberSet.makeRuntimePromise<never>();
    const routes: Record<
      ServedOrigin,
      (request: Request, url: URL, origins: Origins) => Effect.Effect<Response>
    > = {
      matter: (request, url, origins) =>
        page(url, origins, askedOf(request.headers), spannedOf(request.headers)),
      files: (request, url, origins) => {
        const disk = diskPathOf(url.pathname, process.platform);
        return disk
          ? diskFile(disk, request.headers.get("range"), origins.matter)
          : Effect.succeed(notFound());
      },
      "mcp-apps": (_request, url) => documents.serve(url),
    };
    const served: Served = (request, { origin, url }, origins) =>
      run(routes[origin](request, url, origins));
    return served;
  });

/** Matter's own origin: an attachment's copy, a package's file, whole or
 * by the span asked (a video a quark ships seeks), and the page's own
 * files. */
const pageRoutes = (uiRoot: string) =>
  Effect.gen(function* () {
    const states = yield* QuarkStates;
    const served = yield* ServedPackages;
    const attachments = yield* Attachments;
    return Effect.fn("ServedRoutes.page")(function* (
      url: URL,
      origins: Origins,
      asked: Asked,
      spanned: Spanned,
    ) {
      // An attachment's copy, wherever it is now, by its ID and name alone.
      const attached = ATTACHED.exec(url.pathname);
      if (attached) {
        const path = yield* attachments.copy(
          decodeURIComponent(attached[1] ?? ""),
          decodeURIComponent(attached[2] ?? ""),
        );
        const file = path && (yield* fileResponse(path, null));
        if (!file) return notFound();
        file.headers.set("content-security-policy", ATTACHMENT_POLICY);
        file.headers.set("x-content-type-options", "nosniff");
        return file;
      }
      const packaged = packageFileOf(url);
      if (packaged) {
        const { id, revision, file } = packaged;
        const current = Ref.getUnsafe(states.installed).find(
          (quark) => quark.manifest.id === id && quark.enabled && !quark.error,
        );
        const entry = revision
          ? yield* served.served(id, revision)
          : // A source map, say, which names no revision: the running package's.
            current && { directory: current.directory };
        if (!entry || (entry.only !== undefined && file !== entry.only)) return notFound();
        // A URL that names its revision names its content, by its hash: kept for good.
        const path = servedFile(entry.directory, file);
        const kept =
          path && (yield* keptFile(path, asked, revision ? KEPT_FOR_GOOD : undefined, spanned));
        return kept || notFound();
      }
      return (yield* pageFile(uiRoot, url, origins, asked)) ?? notFound();
    });
  });
