// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/provider/antigravityUsageLimits.ts
import { spawn } from "node:child_process";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ownProcess, ProcessLedger } from "../../owned-process.ts";
import { compareVersions } from "../engines.ts";
import type { QuotaReading, QuotaWindow } from "../quota.ts";
import { AGY_USAGE } from "./antigravity-engine.ts";
import { agyEnv, tempFolder } from "./antigravity-launch.ts";

/** What Usage shows of an engine whose limits couldn't be read: nothing. */
export const NO_LIMITS: QuotaReading = { state: "ok", windows: [], extraUsage: false };

/** What Usage shows for an `agy` older than `AGY_USAGE`, which can't say its limits. */
const TOO_OLD_FOR_LIMITS: QuotaReading = {
  ...NO_LIMITS,
  note: `Update Antigravity to ${AGY_USAGE} or newer to see limits.`,
};

/** How long `agy usage` has to answer: it asks Google, as `/usage` does. */
const USAGE_MS = 15_000;
/** What Matter reads of what `agy usage` prints, far past its answer's 2 KB:
 * a flood ends it rather than fill Matter's memory. */
const USAGE_BYTES = 262_144;
/** `agy usage`'s exit where the session has no account quota to read, as one
 * signed in with a `GEMINI_API_KEY` has (`agy` 1.5.22's changelog). */
const NO_ACCOUNT_QUOTA = 2;

/** One window of `agy usage --json`: only what Matter reads of it. */
const Bucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Finite),
  reset_time: Schema.optional(Schema.String),
});
/** `agy usage --json`'s answer (`agy` 1.5.24): its quota is the command's data. */
const Usage = Schema.Struct({
  status: Schema.Literal("SUCCESS"),
  command: Schema.Struct({
    name: Schema.Literal("usage"),
    data: Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.optional(Schema.String),
          buckets: Schema.optional(Schema.Array(Bucket)),
        }),
      ),
    }),
  }),
});

/** Each window `agy` names, by its length. */
const LENGTHS: Record<string, { label: string; short: string }> = {
  "5h": { label: "5-hour", short: "5h" },
  weekly: { label: "7-day", short: "7d" },
};

/** The models a bucket meters: Argon and Carbon apart from the other Gemini models. */
function family(bucketId: string, group: string | undefined): string {
  if (bucketId.startsWith("gemini-argon-")) return group || "Gemini Argon";
  if (bucketId.startsWith("gemini-carbon-")) return group || "Gemini Carbon";
  if (bucketId.startsWith("gemini-")) return "Gemini";
  if (bucketId.startsWith("3p-")) return "Claude & GPT";
  return group || bucketId;
}

/** The windows of `agy usage --json`'s output, read at `readAt`, each a group
 * of models' own (`other`): none bounds every request. A reset that isn't
 * after the read is none: an untouched window says the epoch. Output that
 * doesn't fit is no limits. */
export function agyQuota(output: string, readAt: number): QuotaReading {
  const read = Schema.decodeUnknownResult(Schema.fromJsonString(Usage))(output);
  if (!Result.isSuccess(read)) return NO_LIMITS;
  const windows = new Map<string, QuotaWindow>();
  for (const group of read.success.command.data.groups)
    for (const bucket of group.buckets ?? []) {
      if (bucket.remaining_fraction === undefined) continue;
      const named = family(bucket.id, group.name?.trim());
      const kind = LENGTHS[bucket.window ?? ""] ?? {
        label: bucket.name?.trim() || "limit",
        short: "limit",
      };
      const reset = Date.parse(bucket.reset_time ?? "");
      windows.set(bucket.id, {
        id: bucket.id,
        label: `${named} ${kind.label}`,
        short: `${named} ${kind.short}`,
        scope: "other",
        usedPercent: (1 - Math.max(0, Math.min(1, bucket.remaining_fraction))) * 100,
        ...(reset > readAt ? { resetsAt: reset } : {}),
      });
    }
  return { state: "ok", windows: [...windows.values()], extraUsage: false };
}

/** Why `agy`'s limits weren't read, for one line of Matter's log: never what
 * `agy usage` printed, which names the account. */
class LimitsUnread extends Schema.TaggedError<LimitsUnread>()("LimitsUnread", {
  why: Schema.String,
}) {}

/** The session has no account quota (`NO_ACCOUNT_QUOTA`): nothing to show,
 * and nothing went wrong. */
class NoAccountQuota extends Schema.TaggedError<NoAccountQuota>()("NoAccountQuota", {}) {}

/** The `agy` a conversation runs, whose limits are read. */
export interface AgyProgram {
  readonly binary: string;
  readonly version: string;
}

export interface AgyLimitsDeps {
  /** The environment Matter runs `agy` with. */
  readonly env: Readonly<Record<string, string>>;
  /** Where each `agy`'s temporary folder is made (`agyTemps`). */
  readonly temps: string;
  readonly ledger: ProcessLedger["Service"];
  readonly log: (text: string) => void;
}

/** When a read is asked for: a turn's end, or a conversation opening. */
export type LimitsWhen = "turn" | "open";

/** One read: `agy usage --json`, in a group of its own recorded like every
 * process Matter starts, with no display and a temporary folder of its own,
 * ended at `USAGE_MS` or once it prints more than `USAGE_BYTES`. */
const readOnce = (deps: AgyLimitsDeps, program: AgyProgram) =>
  Effect.scoped(
    Effect.gen(function* () {
      const temp = yield* tempFolder(deps.temps).pipe(
        Effect.mapError(() => new LimitsUnread({ why: "Matter couldn't prepare agy's folder" })),
      );
      const readAt = yield* Clock.currentTimeMillis;
      const printed: Buffer[] = [];
      const flooded = Deferred.makeUnsafe<void>();
      const opened = yield* ownProcess((leader) => {
        const child = spawn(program.binary, ["usage", "--json"], {
          env: agyEnv(deps.env, temp, true),
          stdio: ["ignore", "pipe", "ignore"],
          ...leader,
        });
        // Read from its start: Node throws away what a process printed unread
        // when it exits.
        let bytes = 0;
        child.stdout.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > USAGE_BYTES) Deferred.doneUnsafe(flooded, Exit.void);
          else printed.push(chunk);
        });
        return child;
      }).pipe(Effect.mapError(() => new LimitsUnread({ why: "Matter couldn't start agy usage" })));
      const heard = yield* Effect.raceAll([
        Deferred.await(flooded).pipe(Effect.as("too much" as const)),
        opened.closed.pipe(
          Effect.map(({ code }) => ({ code })),
          Effect.catchTag("NotStarted", () => Effect.succeed("not started" as const)),
        ),
        Effect.sleep(USAGE_MS).pipe(Effect.as("no answer" as const)),
      ]);
      // Ending the scope ends what still runs of it.
      if (heard === "too much")
        return yield* new LimitsUnread({ why: "agy usage printed too much" });
      if (heard === "no answer")
        return yield* new LimitsUnread({
          why: `agy usage didn't answer in ${USAGE_MS / 1000} s`,
        });
      if (heard === "not started") return yield* new LimitsUnread({ why: "agy didn't start" });
      if (heard.code === NO_ACCOUNT_QUOTA) return yield* new NoAccountQuota();
      if (heard.code !== 0)
        return yield* new LimitsUnread({ why: `agy usage ended with code ${heard.code}` });
      const reading = agyQuota(Buffer.concat(printed).toString("utf8"), readAt);
      if (reading.windows.length === 0)
        return yield* new LimitsUnread({ why: "agy usage's answer held no limit Matter reads" });
      return reading;
    }),
  ).pipe(Effect.provideService(ProcessLedger, deps.ledger));

/**
 * Antigravity's usage limits, as `agy usage --json` says them: an `agy` older
 * than `AGY_USAGE` isn't run, and Usage says to update it. Asked at a turn's end and as a
 * conversation opens, never on a timer; never two at once (one asked
 * meanwhile waits for the running one); after a failure, not again until a
 * turn ends. A failure shows nothing and logs one line, once for each new
 * reason; a session with no account quota shows nothing and logs nothing;
 * nothing fails a turn.
 */
export const makeAgyLimits = Effect.fn("AntigravityLimits.make")(function* (deps: AgyLimitsDeps) {
  const running = yield* Ref.make<Deferred.Deferred<QuotaReading | undefined> | undefined>(
    undefined,
  );
  const failed = yield* Ref.make(false);
  const lastWhy = yield* Ref.make<string | undefined>(undefined);
  const read = (program: AgyProgram) =>
    readOnce(deps, program).pipe(
      Effect.tap(() => Effect.andThen(Ref.set(failed, false), Ref.set(lastWhy, undefined))),
      Effect.catchTag("LimitsUnread", ({ why }) =>
        Effect.gen(function* () {
          yield* Ref.set(failed, true);
          if ((yield* Ref.getAndSet(lastWhy, why)) !== why)
            deps.log(`Antigravity's limits aren't shown: ${why}`);
          return NO_LIMITS;
        }),
      ),
      Effect.catchTag("NoAccountQuota", () => Effect.as(Ref.set(failed, true), NO_LIMITS)),
    );
  /** The reading for Usage of `program`'s account, or none where nothing was read. */
  return (when: LimitsWhen, program: AgyProgram): Effect.Effect<QuotaReading | undefined> =>
    Effect.gen(function* () {
      if (compareVersions(program.version, AGY_USAGE) < 0) return TOO_OLD_FOR_LIMITS;
      if (when === "open" && (yield* Ref.get(failed))) return undefined;
      const mine = yield* Deferred.make<QuotaReading | undefined>();
      const held = yield* Ref.modify(running, (now) => (now ? [now, now] : [undefined, mine]));
      if (held) return yield* Deferred.await(held);
      return yield* read(program).pipe(
        Effect.onExit((exit) =>
          Effect.andThen(
            Deferred.succeed(mine, Exit.isSuccess(exit) ? exit.value : undefined),
            Ref.set(running, undefined),
          ),
        ),
      );
    });
});
