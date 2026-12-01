import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import {
  fetchingFolder,
  filesHash,
  placeCopy,
  removeCopy,
  removeFetching,
  removeOtherCopies,
  removeStaleFetching,
  verifiedCopy,
} from "../home/claude-sdk.ts";
import { eachEntry, writablePath } from "../installer/quark-files.ts";
import { failureAccount, problemText } from "../sdk/errors.ts";
import { tryPromiseToEnd } from "../settled-promise.ts";
import { sharedRuns } from "../shared-runs.ts";
import { diskFull } from "../updates/disk.ts";
import { download, UpdateDownloadFailed } from "../updates/download.ts";
import type { Sdk, SdkSource } from "./drivers/claude-sdk.ts";
import { EngineStartFailed } from "./drivers/engine.ts";
import { ENGINES } from "./engines.ts";

// Claude's driver runs Anthropic's Claude Agent SDK, which Matter doesn't
// ship: as Claude is first used on a computer, its own Matter downloads the
// pinned version's tarball from npm, checks it against the pinned integrity
// before anything of it is unpacked, unpacks it into a folder of its own,
// checks the files against the pinned hash, imports it from there, and only
// then puts it in place in the home (`src/home/claude-sdk.ts`). Its code runs
// as the person, so only what this build pins is ever unpacked or loaded:
// never a copy of another version, whatever the home holds.

/** The SDK Matter is built against: its version; npm's `dist.integrity` of
 * that version's tarball and the tarball's size, as
 * `npm pack @anthropic-ai/claude-agent-sdk@<version> --dry-run --json` says
 * them (`integrity`, `size`); and the hash of its files unpacked, as
 * `packageHash` (`src/home/registry.ts`) reads them, each written 0644.
 * `tests/claude-sdk-pin.test.ts` checks them against the dev dependency
 * `package.json` names. */
export const CLAUDE_SDK = {
  name: "@anthropic-ai/claude-agent-sdk",
  version: "0.3.319",
  integrity:
    "sha512-7X+sh4uZv/u4OL4I4cQvMr9N3NM6FDiuyk829hFylgbrnNwVyiGElWEDWGuO26zwMIxmgpKdPoDILoFIHh1uwA==",
  bytes: 1_488_068,
  files: "598c8cf4601aab7a2bd63c98dec71e99ffa4d6e74d3768a06542b1468a2aaf5e",
} as const satisfies SdkPin;

export interface SdkPin {
  readonly name: string;
  readonly version: string;
  readonly integrity: `sha512-${string}`;
  readonly bytes: number;
  readonly files: string;
}

/** npm's registry, over HTTPS. */
const REGISTRY = "https://registry.npmjs.org";

/** The module the package's exports name for its root, which Matter imports. */
const ENTRY = "sdk.mjs";

/** What Matter reads of the tarball unpacked, well past the pinned one's 21
 * files and 5 MB: what a tarball that verified can't hold more of. */
const UNPACK_LIMITS = { entries: 1000, bytes: 128 * 1024 * 1024, deadlineMs: 120_000 };

/** The longest one download may take, apart from the engine's start, which
 * waits for it: every Try again joins the one under way, so one that never
 * ended would hold them all. A fetch's folder older than twice it belongs to
 * no fetch still under way. */
const FETCH_MS = 5 * 60_000;

/** Where npm keeps `pin`'s tarball. */
export const tarballUrl = (registry: string, pin: SdkPin) =>
  `${registry}/${pin.name}/-/${pin.name.slice(pin.name.indexOf("/") + 1)}-${pin.version}.tgz`;

/** Why the SDK isn't there to run: the registry couldn't be reached, it
 * answered with another status, its answer stopped before it was whole, the
 * download took longer than its bound, what came isn't the pinned tarball,
 * it didn't load, or the disk is full or couldn't be written. */
class Unavailable extends Data.TaggedError("ClaudeSdkUnavailable")<{
  readonly reason:
    | "unreached"
    | "answered"
    | "interrupted"
    | "slow"
    | "mismatch"
    | "unloadable"
    | "noSpace"
    | "unsaved";
  readonly report: string;
  readonly status?: number;
}> {}
const mismatch = (report: string) => new Unavailable({ reason: "mismatch", report });
/** A refusal of the disk's, its cause read for a full disk. */
const saving = (cause: unknown) =>
  new Unavailable({ reason: diskFull(cause) ? "noSpace" : "unsaved", report: problemText(cause) });

const title = ENGINES.claude.title;
/** What Matter does while the SDK downloads, in the person's words. */
export const DOWNLOADING = `Downloading ${title}'s SDK from npm`;
/** What the person reads, with Try again, for each reason. */
const words = (failure: Unavailable, host: string) => {
  switch (failure.reason) {
    case "unreached":
      return {
        message: `${title} needs one download, and Matter couldn't connect to ${host}`,
        guidance: "Check your connection, then try again.",
      };
    case "answered":
      return {
        message: `${host} answered ${failure.status} to ${title}'s one download`,
        guidance: "Try again later.",
      };
    case "interrupted":
      return {
        message: `${title}'s download from ${host} stopped before it was whole`,
        guidance: "Check your connection, then try again.",
      };
    case "slow":
      return {
        message: `${title}'s download from ${host} didn't finish within ${FETCH_MS / 60_000} minutes`,
        guidance: "Check your connection, then try again.",
      };
    case "mismatch":
      return {
        message: `What ${host} sent isn't the download ${title} needs, so Matter didn't keep it`,
        guidance: "Try again later.",
      };
    case "unloadable":
      return {
        message: `${title}'s download from ${host} didn't load, so Matter didn't keep it`,
        guidance: "Try again later.",
      };
    case "noSpace":
      return {
        message: `There isn't enough disk space for ${title}'s download from ${host}`,
        guidance: "Free some disk space, then try again.",
      };
    case "unsaved":
      return {
        message: `Matter couldn't save ${title}'s download from ${host}`,
        guidance: "Try again.",
      };
  }
};

/** Why a download failed, by its code (`download`): `answered`, that the
 * registry answered before. */
const downloadReason = (code: string, answered: boolean): Unavailable["reason"] => {
  switch (code) {
    case "UPDATE_NO_SPACE":
      return "noSpace";
    case "DOWNLOAD_UNSAVED":
      return "unsaved";
    case "DOWNLOAD_SIZE_WRONG":
      return "mismatch";
    case "DOWNLOAD_CUT_SHORT":
      return "interrupted";
    default:
      return answered ? "interrupted" : "unreached";
  }
};

/** npm's `sha512-<base64>` of `file`. */
const integrityOf = (file: string) =>
  Effect.suspend(() => {
    const hash = createHash("sha512");
    return Stream.fromAsyncIterable(createReadStream(file), saving).pipe(
      Stream.runForEach((part) =>
        Effect.sync(() => {
          hash.update(part as Buffer);
        }),
      ),
      Effect.map(() => `sha512-${hash.digest("base64")}`),
    );
  });

/** Writes the tarball's files into `files`, which it makes: each one a plain
 * file under its `package/` folder, as npm packs them, and nothing else. A
 * link or any other kind of entry, and a path that leaves the folder, refuse
 * the tarball; no link is made, so none is followed, and no file is written
 * over another (`wx`). */
const unpack = (tarball: string, files: string) =>
  eachEntry(
    createReadStream(tarball),
    (entry) =>
      Effect.gen(function* () {
        if (entry.kind === "folder") return;
        const inside = entry.path.startsWith("package/")
          ? entry.path.slice("package/".length)
          : undefined;
        if (inside === undefined || !writablePath(inside))
          return yield* mismatch(`${entry.path} is outside the package's folder`);
        if (entry.kind !== "file") return yield* mismatch(`${entry.path} isn't a plain file`);
        const target = resolve(files, ...inside.split("/"));
        // `writablePath` already refuses every name that could leave it.
        const within = relative(files, target);
        if (isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`))
          return yield* mismatch(`${entry.path} is outside the package's folder`);
        const bytes = yield* entry.content.pipe(
          Stream.runCollect,
          Effect.map((chunks) => Buffer.concat(chunks)),
        );
        yield* tryPromiseToEnd({
          try: async () => {
            await mkdir(dirname(target), { recursive: true, mode: 0o700 });
            await writeFile(target, bytes, { flag: "wx", mode: 0o644 });
          },
          catch: saving,
        });
      }),
    { ...UNPACK_LIMITS, gzip: true },
  ).pipe(
    Effect.mapError((error) =>
      error instanceof Unavailable
        ? error
        : mismatch(`It can't be unpacked: ${failureAccount(error)}`),
    ),
  );

/** The SDK's two functions the driver calls, from the files at `files`.
 * Node keeps a module that failed by its address for the process's life, so
 * a download is imported from its own fetch's folder: a package that doesn't
 * load is never put in place, and one that loads serves from memory once its
 * folder is renamed into place. */
const imported = (files: string) =>
  Effect.tryPromise({
    try: (): Promise<Record<string, unknown>> => import(pathToFileURL(join(files, ENTRY)).href),
    catch: (cause) =>
      new Unavailable({
        reason: "unloadable",
        report: `${join(files, ENTRY)} didn't load: ${problemText(cause)}`,
      }),
  }).pipe(
    Effect.flatMap(({ query, getSessionInfo }) =>
      typeof query === "function" && typeof getSessionInfo === "function"
        ? Effect.succeed({ query, getSessionInfo } as Sdk)
        : Effect.fail(
            new Unavailable({
              reason: "unloadable",
              report: `${join(files, ENTRY)} has no query or getSessionInfo`,
            }),
          ),
    ),
  );

/** How the SDK stands, the one state the agent's view, the options cache,
 * a conversation, a box and Settings read: not here yet, so a use downloads
 * it (`needed`); downloading; at hand; or its last download failed, in that
 * failure's own words, until the person's next use tries again. */
export type SdkReadiness =
  | { readonly kind: "needed" }
  | { readonly kind: "downloading"; readonly doing: string }
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly failure: EngineStartFailed };

/**
 * Claude's SDK for this home. `here` answers only a copy at hand, which
 * downloads nothing; `download`, the one way anything downloads, answers
 * the pinned version's copy, a verified one at once, offline too, and
 * otherwise once it is downloaded, for the person's use once someone is
 * signed in. No other version's copy is ever loaded; once the pinned one
 * verifies, they are removed. One download at a time, which every caller
 * meanwhile joins: one giving up ends only its own wait. A copy is verified
 * once a process, as it is first loaded. `stood` hears its readiness.
 */
export const makeClaudeSdk = Effect.fn("ClaudeSdk.make")(function* (options: {
  home: string;
  fetch: typeof fetch;
  /** A line for Matter's log. */
  log: (text: string) => void;
  stood?: (readiness: SdkReadiness) => Effect.Effect<void>;
  /** A test's own registry, tarball and download bound. */
  registry?: string;
  pin?: SdkPin;
  fetchMs?: number;
}) {
  const { home, log } = options;
  const pin = options.pin ?? CLAUDE_SDK;
  const registry = options.registry ?? REGISTRY;
  const { host } = new URL(registry);
  const url = tarballUrl(registry, pin);
  const fetchMs = options.fetchMs ?? FETCH_MS;
  const loaded = yield* Ref.make<Option.Option<Sdk>>(Option.none());
  const readiness = yield* Ref.make<SdkReadiness | undefined>(undefined);
  const stand = (next: SdkReadiness) =>
    Effect.andThen(Ref.set(readiness, next), options.stood?.(next) ?? Effect.void);
  const removeOthers = removeOtherCopies(home, pin.version).pipe(
    Effect.catch(({ cause }) =>
      Effect.sync(() => log(`Claude's other SDKs couldn't be removed: ${problemText(cause)}`)),
    ),
  );
  /** Keeps the module that loaded, at hand from now on. */
  const ready = (sdk: Sdk) =>
    Effect.andThen(Ref.set(loaded, Option.some(sdk)), stand({ kind: "ready" }));
  const failedWith = (failure: Unavailable) =>
    new EngineStartFailed({ ...words(failure, host), detail: { report: failure.report } });

  /** The registry's answer to one request: one with another status than a
   * whole or resumed body fails with it, its body let go. A redirect is
   * followed nowhere: it is the registry's answer, with its status. */
  const get = (at: string, range: string | undefined) =>
    Effect.tryPromise({
      try: (signal) =>
        options.fetch(at, { signal, redirect: "manual", ...(range ? { headers: { range } } : {}) }),
      catch: (cause) =>
        new Unavailable({ reason: "unreached", report: `${at}: ${problemText(cause)}` }),
    }).pipe(
      Effect.flatMap((response) =>
        response.status === 200 || response.status === 206
          ? Effect.succeed(response)
          : Effect.ignore(Effect.tryPromise(async () => response.body?.cancel())).pipe(
              Effect.andThen(
                Effect.fail(
                  new Unavailable({
                    reason: "answered",
                    status: response.status,
                    report: `${at} answered ${response.status}`,
                  }),
                ),
              ),
            ),
      ),
    );

  /** Downloads, checks, unpacks and loads the pinned tarball in a folder of
   * its own, which takes the version's place once it loaded, or goes. */
  const fetched = Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    yield* removeStaleFetching(home, started - 2 * fetchMs).pipe(
      Effect.catch(({ cause }) =>
        Effect.sync(() =>
          log(`Claude's SDK's old downloads couldn't be removed: ${problemText(cause)}`),
        ),
      ),
    );
    const fetching = yield* fetchingFolder(home, started).pipe(
      Effect.mapError(({ cause }) => saving(cause)),
    );
    return yield* Effect.gen(function* () {
      const tarball = join(fetching.folder, "package.tgz");
      // Each failure by its cause, never its words: the disk's whatever the
      // registry sent; a body that ended short stopped; once the registry
      // answered, the connection's failure stopped it, before it never was.
      let answered = false;
      yield* download({
        url,
        file: tarball,
        size: pin.bytes,
        what: `Claude's SDK ${pin.version}`,
        get: (at, range) =>
          get(at, range).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                answered = true;
              }),
            ),
          ),
        progress: () => Effect.void,
        // The tarball is this fetch's own, in its own folder: it may always go.
        clear: (file) =>
          Effect.tryPromise({
            try: () => rm(file, { force: true }),
            catch: (cause) => new UpdateDownloadFailed({ report: problemText(cause) }),
          }).pipe(Effect.as(true)),
      }).pipe(
        Effect.mapError((failure) =>
          failure instanceof Unavailable
            ? failure
            : new Unavailable({
                reason: downloadReason(failure.code, answered),
                report: `${url}: ${failure.report}`,
              }),
        ),
      );
      // Nothing of it is read as a tarball before it checks.
      const integrity = yield* integrityOf(tarball);
      if (integrity !== pin.integrity)
        return yield* mismatch(`${url} is ${integrity}, not ${pin.integrity}`);
      yield* unpack(tarball, fetching.files);
      yield* tryPromiseToEnd({ try: () => rm(tarball), catch: saving });
      const files = yield* filesHash(fetching).pipe(Effect.mapError(({ cause }) => saving(cause)));
      if (files !== pin.files)
        return yield* mismatch(`its files hash ${files}, not the pinned ${pin.files}`);
      const sdk = yield* imported(fetching.files);
      yield* placeCopy(home, fetching, { version: pin.version, integrity: pin.integrity }).pipe(
        Effect.mapError(({ cause }) => saving(cause)),
      );
      return sdk;
    }).pipe(
      Effect.onExit(() => removeFetching(fetching).pipe(Effect.ignore)),
      Effect.timeoutOrElse({
        duration: fetchMs,
        orElse: () =>
          Effect.fail(
            new Unavailable({
              reason: "slow",
              report: `${url}: not whole within ${fetchMs / 1000} s`,
            }),
          ),
      }),
    );
  });

  const runs = yield* sharedRuns(yield* FiberMap.make<"fetch", Sdk, Unavailable>());
  const fetchPinned = runs(
    "fetch",
    stand({ kind: "downloading", doing: DOWNLOADING }).pipe(
      Effect.andThen(fetched),
      Effect.tap(ready),
      Effect.tap(() => removeOthers),
      Effect.tap(() =>
        Effect.sync(() =>
          log(`Claude's SDK ${pin.version} is downloaded from ${host} and verified`),
        ),
      ),
      Effect.tapError((failure) =>
        Effect.andThen(
          stand({ kind: "failed", failure: failedWith(failure) }),
          Effect.sync(() =>
            log(`Claude's SDK ${pin.version} wasn't downloaded: ${failure.report}`),
          ),
        ),
      ),
      Effect.onInterrupt(() => stand({ kind: "needed" })),
    ),
  );

  /** The pinned version's copy here, loaded, where it verifies; none where it
   * isn't there, doesn't verify, or doesn't load, which the log says: one
   * that doesn't load goes, for a download to replace. */
  const verified = Effect.gen(function* () {
    const copy = yield* verifiedCopy(home, pin);
    if (copy.kind === "unverified")
      log(
        `Claude's SDK ${pin.version} in ${home} didn't verify, so it is downloaded again: ${copy.why}`,
      );
    if (copy.kind !== "verified") return Option.none<Sdk>();
    const sdk = yield* imported(copy.files).pipe(
      Effect.tapError(({ report }) =>
        Effect.andThen(
          Effect.sync(() => log(`${report}, so it is downloaded again`)),
          removeCopy(home, pin.version).pipe(Effect.ignore),
        ),
      ),
      Effect.option,
    );
    if (Option.isSome(sdk)) {
      yield* ready(sdk.value);
      yield* removeOthers;
    }
    return sdk;
  });

  // `use` and `signedIn` say who may download: the person using Claude now,
  // as Claude said someone is signed in. Nothing here can make either.
  const theDoor: SdkSource["download"] = (_use, _signedIn) =>
    Effect.gen(function* () {
      const known = yield* Ref.get(loaded);
      if (Option.isSome(known)) return known.value;
      const copy = yield* verified;
      if (Option.isSome(copy)) return copy.value;
      return yield* fetchPinned;
    }).pipe(Effect.mapError(failedWith), Effect.withSpan("ClaudeSdk.download"));

  /** The copy at hand: one loaded already, else the pinned one's, verified.
   * A download under way isn't waited for. None here, it is needed, unless
   * a download is under way or its failure stands until the next use. */
  const atHand: SdkSource["here"] = Effect.gen(function* () {
    const known = yield* Ref.get(loaded);
    if (Option.isSome(known)) return known;
    const found = yield* verified;
    const now = yield* Ref.get(readiness);
    if (Option.isNone(found) && now?.kind !== "downloading" && now?.kind !== "failed")
      yield* stand({ kind: "needed" });
    return found;
  });

  return { download: theDoor, here: atHand } satisfies SdkSource;
});
