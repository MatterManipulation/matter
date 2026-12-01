import { randomUUID } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { QuarkBuilding, QuarkInstallFailure } from "../sdk/desktop.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { QuarkInstallCancelledError } from "./failures.ts";
import { isGitFailure } from "./git.ts";
import { isSiteFailure } from "./site-transport.ts";

/** What an update check found for a quark: its source's newer commit, with
 * the version there; for a changed quark, the update of what it was made
 * from, at that commit, tree and version; or why its source couldn't be read. */
export type QuarkUpdate =
  | { commit: string; version: string }
  /** A newer version written for a newer kit than this Matter's: nothing to take. */
  | { newer: { version: string } }
  | { upstream: { commit: string; tree: string; version: string; title: string } }
  | { problem: Problem };

/**
 * What the installer tells the windows, which they draw: the updates the
 * last check found, the quarks taken together whose installs haven't ended,
 * each build running by its own ID, and each failed install by its quark
 * until that quark builds again (the card under Matter's mark shows those no
 * window started).
 */
export interface InstallerStatus {
  readonly offers: ReadonlyMap<string, QuarkUpdate>;
  readonly taking: ReadonlySet<string>;
  readonly building: ReadonlyMap<string, QuarkBuilding>;
  readonly failures: ReadonlyMap<string, QuarkInstallFailure>;
}

export const noStatus: InstallerStatus = {
  offers: new Map(),
  taking: new Set(),
  building: new Map(),
  failures: new Map(),
};

/** A quark's update as the windows show it: none while its update is on its way. */
export const updateIn = (status: InstallerStatus, quarkId: string) =>
  status.taking.has(quarkId) ? undefined : status.offers.get(quarkId);

/** What `status` says, as the windows' snapshot holds it. */
export const statusView = (status: InstallerStatus) => ({
  building: [...status.building.values()],
  failed: [...status.failures.values()],
  waiting: [...status.taking],
});

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) => {
  const next = new Map(map);
  next.delete(key);
  return next;
};

/** The status, and the IDs its failures were thrown with: a reply carries
 * its failure's ID, never a second notice, even once a retry has removed it
 * from the status. */
export interface Accounts {
  readonly status: SubscriptionRef.SubscriptionRef<InstallerStatus>;
  readonly failureIds: WeakMap<object, string>;
}

/**
 * What the installer has under way, which the windows draw and a change's
 * reply reads: its own, held beneath it so that the change an install
 * stores through (`QuarkChanges`) reads it too without needing the installer.
 */
export class InstallProgress extends Context.Service<
  InstallProgress,
  Accounts & {
    /** The ID of the failure notice an install's failure made, which its
     * reply carries so the window shows no second notice. */
    readonly failureId: (failure: unknown) => string | undefined;
  }
>()("@matter/InstallProgress") {
  static readonly layer = Layer.effect(
    InstallProgress,
    Effect.gen(function* () {
      const status = yield* SubscriptionRef.make(noStatus);
      const failureIds = new WeakMap<object, string>();
      return InstallProgress.of({
        status,
        failureIds,
        failureId: (failure) =>
          typeof failure === "object" && failure !== null ? failureIds.get(failure) : undefined,
      });
    }),
  );
}

/** Runs one install of `what` as the one owner of its failure, at whatever
 * step: a quark that builds again no longer shows why it failed before, and
 * one that fails keeps why, by whoever started it, until it builds again. A
 * cancel and an interruption are no failure. */
export const attempt = <A, E, R>(
  { status, failureIds }: Accounts,
  what: Pick<QuarkInstallFailure, "quark" | "title" | "kind" | "source">,
  by: QuarkBuilding["by"],
  install: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const before = (yield* SubscriptionRef.get(status)).failures.get(what.quark);
    if (before)
      yield* SubscriptionRef.update(status, (now) => ({
        ...now,
        failures: without(now.failures, what.quark),
      }));
    return yield* install.pipe(
      Effect.onError((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        const error = Cause.squash(cause);
        const problem = problemOf(error);
        // A rebuild that finds its quark changed by the person's own install
        // hasn't failed: the quark is theirs.
        const theirs = by === "matter" && problem.code === "QUARK_CHANGED";
        if (theirs || error instanceof QuarkInstallCancelledError) return Effect.void;
        // The same failure again keeps its ID, so one the person dismissed
        // stays dismissed: the same code and words, whatever the tools said.
        // Updates taken again are the person's new try: its failure shows again.
        const same =
          by !== "updates" &&
          before !== undefined &&
          before.problem.code === problem.code &&
          before.problem.message === problem.message;
        const id = same ? before.id : randomUUID();
        if (typeof error === "object" && error !== null) failureIds.set(error, id);
        return SubscriptionRef.update(status, (now) => ({
          ...now,
          failures: new Map(now.failures).set(what.quark, {
            id,
            ...what,
            by,
            reason: reasonFor(what.kind, problem),
            problem,
          }),
        }));
      }),
    );
  });

/** Shows a build running under `id` until `work` ends, its step moved by
 * the `moved` it hands `work`. */
export const shownBuilding = <A, E, R>(
  status: SubscriptionRef.SubscriptionRef<InstallerStatus>,
  id: string,
  building: Omit<QuarkBuilding, "id" | "step">,
  work: (moved: (step: QuarkBuilding["step"]) => Effect.Effect<void>) => Effect.Effect<A, E, R>,
) => {
  const moved = (step: QuarkBuilding["step"]) =>
    SubscriptionRef.update(status, (now) => {
      const shown = now.building.get(id);
      return shown && shown.step !== step
        ? { ...now, building: new Map(now.building).set(id, { ...shown, step }) }
        : now;
    });
  return Effect.acquireUseRelease(
    SubscriptionRef.update(status, (now) => ({
      ...now,
      building: new Map(now.building).set(id, { id, ...building, step: "building" }),
    })),
    () => work(moved),
    () =>
      SubscriptionRef.update(status, (now) => ({ ...now, building: without(now.building, id) })),
  );
};

/** What a failed install means to the person, in their words: a tool's
 * never reach them, and what they can't fix goes to Matter's agent. Read
 * from the failure's code, so Settings, a quark's window and the install
 * card say the same. */
export function reasonFor(kind: QuarkBuilding["kind"], problem: Problem): string {
  if (
    isGitFailure(problem.code) ||
    isSiteFailure(problem.code) ||
    problem.code === "QUARK_CONTENT_REFUSED" ||
    problem.code === "QUARK_TOO_LARGE" ||
    problem.code === "QUARK_DISK_FULL" ||
    problem.code === "PROVIDER_MISSING" ||
    problem.code === "QUARK_NEEDS_UPDATE" ||
    problem.code === "QUARK_NEEDS_NEWER_MATTER" ||
    problem.code === "QUARK_START_FAILED" ||
    // The kit's own failure, in the words Settings → Quarks says it in.
    problem.code === "KIT_UNAVAILABLE"
  )
    return problem.message;
  if (problem.code === "QUARK_BUILD_FAILED")
    return kind === "rebuild" ? "It doesn't work with this version of Matter" : "It doesn't work";
  return {
    rebuild: "Matter couldn't set it up again",
    install: "Matter couldn't install it",
    update: "Matter couldn't update it",
  }[kind];
}
