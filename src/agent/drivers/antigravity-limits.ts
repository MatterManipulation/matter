// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/provider/antigravityUsageLimits.ts
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { missingFile } from "../../sdk/files.ts";
import type { QuotaReading, QuotaWindow } from "../quota.ts";

/** Google's quota summary for `agy`'s account, at the host `agy` itself talks
 * to (`agy acp --help`, `--cloud_code_endpoint`). An undocumented address
 * that may change: every field is read through `Summary`. */
export const QUOTA_URL =
  "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";

/** The user agent T3 Code sends as `agy`'s. */
const agyUserAgent = (platform: string, arch: string) =>
  `antigravity/hub/2.24.0 (aidev_client; os_type=${platform}; arch=${arch}; cl=963137146)`;

/** Where `agy` keeps its sign-in where it has no system keyring, under the
 * person's home folder. */
export const TOKEN_FILE = join(".gemini", "antigravity-cli", "antigravity-oauth-token");

/** What Usage shows of an engine whose limits couldn't be read: nothing. */
export const NO_LIMITS: QuotaReading = { state: "ok", windows: [], extraUsage: false };

/** The sign-in `agy` keeps: only its access token and its expiry are read. */
const Stored = Schema.Struct({
  token: Schema.Struct({
    access_token: Schema.NonEmptyString,
    expiry: Schema.optional(Schema.String),
  }),
});
const Bucket = Schema.Struct({
  bucketId: Schema.NonEmptyString,
  remainingFraction: Schema.optional(Schema.Finite),
  resetTime: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});
const Summary = Schema.Struct({
  groups: Schema.optional(
    Schema.Array(
      Schema.Struct({
        displayName: Schema.optional(Schema.String),
        buckets: Schema.optional(Schema.Array(Bucket)),
      }),
    ),
  ),
  buckets: Schema.optional(Schema.Array(Bucket)),
});

/** Each window `agy`'s summary names, by its length. */
const LENGTHS: Record<string, { label: string; short: string; minutes: number }> = {
  "5h": { label: "5-hour", short: "5h", minutes: 5 * 60 },
  weekly: { label: "7-day", short: "7d", minutes: 7 * 24 * 60 },
};

/** The models a bucket meters: Argon and Carbon apart from the other Gemini models. */
function family(bucketId: string, group: string | undefined): string {
  if (bucketId.startsWith("gemini-argon-")) return group || "Gemini Argon";
  if (bucketId.startsWith("gemini-carbon-")) return group || "Gemini Carbon";
  if (bucketId.startsWith("gemini-")) return "Gemini";
  if (bucketId.startsWith("3p-")) return "Claude & GPT";
  return group || bucketId;
}

/** The windows of a `retrieveUserQuotaSummary` answer asked at `requestedAt`,
 * each a group of models' own (`other`): none bounds every request. An answer
 * that doesn't fit is no limits. */
export function agyQuota(answer: unknown, requestedAt: number): QuotaReading {
  const read = Schema.decodeUnknownResult(Summary)(answer);
  if (!Result.isSuccess(read)) return NO_LIMITS;
  const summary = read.success;
  const groups = summary.groups?.some((group) => group.buckets?.length)
    ? summary.groups
    : [{ displayName: undefined, buckets: summary.buckets }];
  const windows = new Map<string, QuotaWindow>();
  for (const group of groups ?? [])
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled || bucket.remainingFraction === undefined) continue;
      const named = family(bucket.bucketId, group.displayName?.trim());
      const length = LENGTHS[bucket.window ?? ""];
      const kind = length ?? { label: bucket.displayName?.trim() || "limit", short: "limit" };
      const reset = Date.parse(bucket.resetTime ?? "");
      // An untouched bucket says a rolling full window from now: no reset.
      const untouched =
        bucket.remainingFraction === 1 &&
        bucket.description === undefined &&
        length !== undefined &&
        Math.abs(reset - requestedAt - length.minutes * 60_000) <= 60_000;
      windows.set(bucket.bucketId, {
        id: bucket.bucketId,
        label: `${named} ${kind.label}`,
        short: `${named} ${kind.short}`,
        scope: "other",
        usedPercent: (1 - Math.max(0, Math.min(1, bucket.remainingFraction))) * 100,
        ...(Number.isFinite(reset) && !untouched ? { resetsAt: reset } : {}),
      });
    }
  return { state: "ok", windows: [...windows.values()], extraUsage: false };
}

/** go-keyring keeps UTF-8, prefixed and encoded on macOS. */
function fromKeyring(secret: string): string {
  if (secret.startsWith("go-keyring-base64:"))
    return Buffer.from(secret.slice("go-keyring-base64:".length), "base64").toString("utf8");
  if (secret.startsWith("go-keyring-encoded:"))
    return Buffer.from(secret.slice("go-keyring-encoded:".length), "hex").toString("utf8");
  return secret;
}

/** Why `agy`'s limits weren't read, for one line of Matter's log: never a
 * token, an answer's body or an account. */
export class LimitsUnread extends Schema.TaggedError<LimitsUnread>()("LimitsUnread", {
  why: Schema.String,
}) {}

/** `agy`'s sign-in from the macOS Keychain, as go-keyring keeps it
 * (service `gemini`, account `antigravity`), by Apple's own `security`. */
const keychainSecret = () =>
  Effect.tryPromise({
    try: () =>
      new Promise<string>((resolve, reject) => {
        execFile(
          "/usr/bin/security",
          ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
          { timeout: 5_000 },
          (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
        );
      }),
    catch: () => new LimitsUnread({ why: "agy's sign-in isn't in the Keychain, or can't be read" }),
  });

/** How many of Secret Service's items `SearchItems` found unlocked and how
 * many locked, as `gdbus` prints its answer (`([objectpath '/…', '/…'], @ao [])`);
 * none for anything else. */
export function searched(output: string): { unlocked: number; locked: number } | undefined {
  const answer = /^\((@ao \[\]|\[objectpath [^\]]*\]), (@ao \[\]|\[objectpath [^\]]*\])\)$/.exec(
    output.trim(),
  );
  if (!answer) return undefined;
  const count = (list = "") => (list.match(/'[^']*'/g) ?? []).length;
  return { unlocked: count(answer[1]), locked: count(answer[2]) };
}

/** Where go-keyring keeps a secret in Secret Service: these attributes, in
 * the login collection. */
const SEARCH_ITEMS = [
  "call",
  "--session",
  "--dest",
  "org.freedesktop.secrets",
  "--object-path",
  "/org/freedesktop/secrets",
  "--method",
  "org.freedesktop.Secret.Service.SearchItems",
  "{'service': 'gemini', 'username': 'antigravity'}",
];

/** `agy`'s sign-in from Secret Service, read only where its item is unlocked:
 * reading a locked one makes the library unlock it, and the keyring then asks
 * the person for its password. Whether it is locked is asked first with
 * `gdbus`, which shows nothing; between the two it may lock, a moment Matter
 * accepts. */
export const secretServiceSecret = (io: {
  readonly search: () => Effect.Effect<string, LimitsUnread>;
  readonly read: () => Effect.Effect<string | undefined, LimitsUnread>;
}) =>
  Effect.gen(function* () {
    const found = searched(yield* io.search());
    if (found === undefined)
      return yield* new LimitsUnread({ why: "Matter couldn't ask the keyring for agy's sign-in" });
    if (found.unlocked === 0)
      return yield* new LimitsUnread({
        why:
          found.locked > 0
            ? "the keyring holding agy's sign-in is locked, and Matter doesn't unlock it"
            : "agy's sign-in isn't in the keyring",
      });
    const secret = yield* io.read();
    if (secret === undefined)
      return yield* new LimitsUnread({ why: "agy's sign-in isn't in the keyring" });
    return secret;
  });

/** The real Secret Service: `gdbus`'s search, then `@napi-rs/keyring`'s
 * read, loaded only then, so a binding that can't load costs only this read. */
const linuxKeyring = () =>
  secretServiceSecret({
    search: () =>
      Effect.tryPromise({
        try: () =>
          new Promise<string>((resolve, reject) => {
            execFile("gdbus", SEARCH_ITEMS, { timeout: 5_000 }, (error, stdout) =>
              error ? reject(error) : resolve(stdout),
            );
          }),
        catch: () =>
          new LimitsUnread({ why: "Matter couldn't ask the keyring, by gdbus, for agy's sign-in" }),
      }),
    read: () =>
      Effect.tryPromise({
        try: () => import("@napi-rs/keyring"),
        catch: () => new LimitsUnread({ why: "Matter's keyring library didn't load" }),
      }).pipe(
        Effect.flatMap(({ AsyncEntry }) =>
          Effect.tryPromise({
            try: (signal) => new AsyncEntry("gemini", "antigravity").getPassword(signal),
            catch: () =>
              new LimitsUnread({ why: "agy's sign-in couldn't be read from the keyring" }),
          }),
        ),
      ),
  });

/** `agy`'s sign-in from the system's keyring where Matter reads one: the
 * Keychain on macOS, Secret Service on Linux. Matter runs no `agy` elsewhere. */
export const systemKeyring = (platform: NodeJS.Platform) => () =>
  platform === "darwin"
    ? keychainSecret()
    : platform === "linux"
      ? linuxKeyring()
      : Effect.fail(new LimitsUnread({ why: `Matter reads no keyring on ${platform}` }));

export interface AgyLimitsDeps {
  /** The person's home folder. */
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly fetch: typeof fetch;
  /** The system keyring's secret for `agy` (`systemKeyring`). */
  readonly keyring: () => Effect.Effect<string, LimitsUnread>;
  readonly log: (text: string) => void;
}

/** When a read is asked for: a turn's end, or a conversation opening. */
export type LimitsWhen = "turn" | "open";

/** One read: `agy`'s token, in memory for this request alone, and Google's answer. */
const readOnce = (deps: AgyLimitsDeps) =>
  Effect.gen(function* () {
    const noFile = `no ~/${TOKEN_FILE}`;
    const saved = yield* Effect.tryPromise({
      try: () => readFile(join(deps.home, TOKEN_FILE), "utf8"),
      catch: (cause) =>
        new LimitsUnread({ why: missingFile(cause) ? noFile : `~/${TOKEN_FILE} couldn't be read` }),
    }).pipe(
      // Without the file, where `agy` keeps it with a system keyring.
      Effect.catchIf(
        (failure) => failure.why === noFile,
        () => Effect.map(deps.keyring(), fromKeyring),
      ),
    );
    const stored = Schema.decodeUnknownResult(Schema.fromJsonString(Stored))(saved);
    if (!Result.isSuccess(stored))
      return yield* new LimitsUnread({ why: "agy's sign-in isn't in a form Matter reads" });
    const { access_token: token, expiry } = stored.success.token;
    const requestedAt = yield* Clock.currentTimeMillis;
    if (!(Date.parse(expiry ?? "") > requestedAt + 60_000))
      return yield* new LimitsUnread({ why: "agy's sign-in has expired; its next turn renews it" });
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        deps.fetch(QUOTA_URL, {
          method: "POST",
          redirect: "manual",
          signal,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "User-Agent": agyUserAgent(deps.platform, deps.arch),
          },
          body: "{}",
        }),
      catch: () => new LimitsUnread({ why: "Google's quota address couldn't be reached" }),
    });
    if (!response.ok)
      return yield* new LimitsUnread({ why: `Google's quota address answered ${response.status}` });
    const answer = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: () => new LimitsUnread({ why: "Google's quota answer wasn't JSON" }),
    });
    const reading = agyQuota(answer, requestedAt);
    if (reading.windows.length === 0)
      return yield* new LimitsUnread({ why: "Google's quota answer held no limit Matter reads" });
    return reading;
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(15),
      orElse: () => Effect.fail(new LimitsUnread({ why: "Google's quota address didn't answer" })),
    }),
  );

/**
 * Antigravity's usage limits, read as T3 Code reads them: `agy`'s own token
 * where `agy` keeps it, sent to Google's quota summary with `agy`'s user agent.
 * Asked at a turn's end and as a conversation opens, never on a timer; never
 * two at once (one asked meanwhile waits for the running one); after a
 * failure, not again until a turn ends. A failure shows nothing and logs one
 * line, once for each new reason; nothing fails a turn.
 */
export const makeAgyLimits = Effect.fn("AntigravityLimits.make")(function* (deps: AgyLimitsDeps) {
  const running = yield* Ref.make<Deferred.Deferred<QuotaReading | undefined> | undefined>(
    undefined,
  );
  const failed = yield* Ref.make(false);
  const lastWhy = yield* Ref.make<string | undefined>(undefined);
  const read = readOnce(deps).pipe(
    Effect.tap(() => Effect.andThen(Ref.set(failed, false), Ref.set(lastWhy, undefined))),
    Effect.catchTag("LimitsUnread", ({ why }) =>
      Effect.gen(function* () {
        yield* Ref.set(failed, true);
        if ((yield* Ref.getAndSet(lastWhy, why)) !== why)
          deps.log(`Antigravity's limits aren't shown: ${why}`);
        return NO_LIMITS;
      }),
    ),
  );
  /** The reading for Usage, or none where nothing was read. */
  return (when: LimitsWhen): Effect.Effect<QuotaReading | undefined> =>
    Effect.gen(function* () {
      if (when === "open" && (yield* Ref.get(failed))) return undefined;
      const mine = yield* Deferred.make<QuotaReading | undefined>();
      const held = yield* Ref.modify(running, (now) => (now ? [now, now] : [undefined, mine]));
      if (held) return yield* Deferred.await(held);
      return yield* read.pipe(
        Effect.onExit((exit) =>
          Effect.andThen(
            Deferred.succeed(mine, Exit.isSuccess(exit) ? exit.value : undefined),
            Ref.set(running, undefined),
          ),
        ),
      );
    });
});
