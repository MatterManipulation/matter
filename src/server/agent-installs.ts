import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { shownDeviceName } from "../contract/computers.ts";
import { type InstalledQuark, identityConflict, type QuarkSource } from "../home/registry.ts";
import { quarkStartFailed, REPLACE_GUIDANCE } from "../installer/failures.ts";
import type { Replaced } from "../installer/fetch.ts";
import type { PreparedFolder } from "../installer/folders.ts";
import type { Installer } from "../installer/installer.ts";
import type { PreparedInstall } from "../installer/reviews.ts";
import { misfit } from "../quark-host/dependencies.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { MATTER_REQUESTER } from "../sdk/confirmations.ts";
import type { MatterState, QuarkManifest } from "../sdk/contracts.ts";
import type { QuarkChange } from "../sdk/desktop.ts";
import { type CodedEnvelope, problemOf } from "../sdk/errors.ts";
import type { QuarkInstallReply, QuarkInstallRequest } from "../sdk/quark-installs.ts";
import { viewsOf } from "../sdk/views.ts";
import type { Thrown } from "../unmoved.ts";
import { type AskContext, personDecides } from "./agent-asks.ts";
import { envelopeOf } from "./agent-envelope.ts";
import type { Confirmations } from "./confirmations.ts";
import { installQuestion } from "./install-questions.ts";

type InstallerFailures = Effect.Error<ReturnType<Installer["Service"]["prepareInstall"]>>;
type FetchFailure = InstallerFailures;
type InvalidInput = InstallerFailures;
type InstallFailure = Effect.Error<ReturnType<Installer["Service"]["prepareFolder"]>>;

/** An install ready to build: `install` runs inside the Quarks change; what
 * was prepared for it lives in the ask's scope. */
interface ReadyInstall {
  readonly install: Effect.Effect<QuarkManifest, InstallFailure>;
  /** The quark from another source it replaces, as the person's card showed it. */
  readonly replaces?: Replaced;
}

const codedFailure = (error: unknown): Effect.Effect<CodedEnvelope> => {
  if (!isCodedFailure(error)) return Effect.die(error);
  const { report, ...problem } = problemOf(error);
  return Effect.succeed({ ...envelopeOf(problem, error.code), ...(report ? { report } : {}) });
};

/**
 * Readies an agent's install: a folder builds as it is, as the agent chose it,
 * unless it replaces a quark installed from another source or takes up the
 * data a removed one left, which only a `replace` does; those, and a Git
 * source, are put to the person in Matter's own dialog first, and only their
 * yes lets it build: a Git source exactly the commit they saw, whose copy the
 * agent may read while they decide, a folder over exactly the quark they saw
 * it replace. What is prepared (a fetched commit, a folder's copy) lives in
 * the scope it is readied in.
 */
/** Replacing a quark from another source hands a different source the old
 * quark's data and keys: refused through the paired-computer door route. */
class ReplaceNotAllowedHere extends matterFailure<ReplaceNotAllowedHere>()(
  "QUARK_REPLACE_LOCAL_ONLY",
  {
    fields: { computer: Schema.String },
    unsent: ["computer"],
    message: ({ computer }) =>
      `Replacing a quark on ${computer} isn't allowed from another computer: a replacement hands a different source the old quark's data and keys.`,
    guidance: ({ computer }) => `Replace it on ${computer} instead.`,
  },
) {}

/** Bringing in an offered upstream update can mark an offer as taken in:
 * refused through the paired-computer door route. */
class UpstreamNotAllowedHere extends matterFailure<UpstreamNotAllowedHere>()(
  "QUARK_UPSTREAM_LOCAL_ONLY",
  {
    fields: { computer: Schema.String },
    unsent: ["computer"],
    message: ({ computer }) =>
      `Bringing in an upstream update on ${computer} isn't allowed from another computer.`,
    guidance: ({ computer }) => `Install that update on ${computer} instead.`,
  },
) {}

const readiedInstall = Effect.fn("AgentInstalls.readied")(function* (
  installer: Pick<Installer["Service"], "prepareFolder" | "prepareInstall">,
  request: QuarkInstallRequest,
  context: AskContext,
  computerName?: Effect.Effect<string>,
): Effect.fn.Return<ReadyInstall | CodedEnvelope, never, Confirmations | Scope.Scope> {
  const replace = "replace" in request && request.replace;
  const askedBy = context.asker ? yield* context.asker.pipe(Effect.result) : undefined;
  if (askedBy?._tag === "Failure") return yield* codedFailure(askedBy.failure);
  const caller = askedBy?.success;
  const fromComputer = caller?.kind === "computer";
  const computer = fromComputer
    ? computerName
      ? yield* computerName
      : "this computer"
    : undefined;
  if (fromComputer && replace)
    return yield* codedFailure(
      new ReplaceNotAllowedHere({ computer: computer ?? "that computer" }),
    );
  if (fromComputer && "folder" in request && request.upstream !== undefined)
    return yield* codedFailure(
      new UpstreamNotAllowedHere({ computer: computer ?? "that computer" }),
    );
  const preparing: Effect.Effect<
    PreparedFolder | PreparedInstall,
    FetchFailure | InstallFailure | InvalidInput,
    Scope.Scope
  > =
    "folder" in request
      ? installer.prepareFolder(request.folder, {
          by: "agent",
          replace,
          ...(request.upstream === undefined ? {} : { upstream: request.upstream }),
          ...(fromComputer ? { review: true } : {}),
        })
      : installer.prepareInstall(request.git, { replace });
  const prepared = yield* preparing.pipe(Effect.result);
  if (prepared._tag === "Failure") {
    const failed = yield* codedFailure(prepared.failure);
    // A folder there may lean on what is beside it; a Git source that does fails anywhere.
    if (fromComputer && "folder" in request && failed.code === "QUARK_NOT_SELF_CONTAINED")
      return {
        ...failed,
        guidance: `A folder installed from another computer must be self-contained. Install it on ${computer} instead.${failed.guidance ? `\n${failed.guidance}` : ""}`,
      } satisfies CodedEnvelope;
    return failed;
  }
  const made = prepared.success;
  const ready: ReadyInstall = {
    install: made.install,
    ...(made.replaces ? { replaces: made.replaces } : {}),
  };
  const kept = "review" in made ? made.review.kept : made.kept;
  const quarkId = "review" in made ? made.review.quark.id : made.quark.id;
  if (kept && (fromComputer || (!replace && !("review" in made))))
    return {
      ok: false,
      code: "QUARK_DATA_KEPT",
      message: `A removed quark left data under the ID ${quarkId}, which this quark would use`,
      guidance: fromComputer
        ? `Adopting a removed quark's data isn't allowed from another computer. Install it on ${computer} instead, or give the new quark another ID.`
        : "To use it, install with replace: true, which Matter puts to the person. For a new quark, give it another ID.",
    } satisfies CodedEnvelope;
  const remote =
    caller?.kind === "computer"
      ? {
          computer: computer ?? "this computer",
          from: shownDeviceName({ name: caller.name, computer: caller.device }),
        }
      : undefined;
  const asked = installQuestion(made, remote ? { remote } : {});
  // A local folder that replaces nothing installs as a folder does.
  if (!asked) return ready;
  const refusal = yield* personDecides(
    asked.input,
    asked.what,
    MATTER_REQUESTER,
    { ...context, ...(caller ? { asker: Effect.succeed(caller) } : {}) },
    // Source review stays on the target: never expose a target review folder across computers.
    "review" in made && !fromComputer ? { folder: made.review.folder } : undefined,
  ).pipe(Effect.orDie);
  return refusal ?? ready;
});

/**
 * An agent's Git or folder install: once readied (a Git source, once the
 * person accepts it), it builds the quark, then stores it as one Quarks change, which
 * activates that quark alone, then answers with what the quark host runs. A
 * quark that built but didn't start answers QUARK_START_FAILED with its
 * startup error. One that doesn't run answers `running: false` with why: the
 * person turned it off.
 */
export interface InstallPorts {
  readonly installer: Pick<Installer["Service"], "prepareFolder" | "prepareInstall">;
  /** Runs `install` as one Quarks change, answering as a change does. */
  readonly change: (
    install: Effect.Effect<QuarkManifest, InstallFailure>,
  ) => Effect.Effect<QuarkChange, Thrown>;
  /** The quarks the host runs now, after the change. */
  readonly running: Effect.Effect<readonly InstalledQuark[]>;
  readonly state: Effect.Effect<MatterState>;
  /** This computer's authenticated name, shown on install cards asked from another computer. */
  readonly computerName?: Effect.Effect<string>;
}

/** What an agent hears when an install built the package already running,
 * so nothing started again: that only its source changed (a replacement,
 * `identityConflict`, whose allowed actions `grantsAfter` says), or, from
 * the same folder, that the edit may not be saved there. */
const builtTheSame = (before: QuarkSource, now: QuarkSource): string =>
  identityConflict({ source: before }, now)
    ? "Its new source built the same package as the one running, so it didn't start again: only where it's installed from changed."
    : now.kind === "folder"
      ? "Its package built the same as the one running, so nothing changed and it didn't start again: check the edit is saved in the folder installed from."
      : "Its package built the same as the one running, so nothing changed and it didn't start again.";

/** What every replacement's answer says of its allowed actions: those the
 * person's own version keeps on, by title, as their card named them, or all
 * off from anywhere else. */
const grantsAfter = ({ keeps }: Replaced): string =>
  !keeps
    ? "It replaced a quark from another source, so all its allowed actions are off until the person turns them on in Settings."
    : keeps.length
      ? `It's the person's own version now: ${keeps.map(({ title }) => `“${title}”`).join(", ")} ${keeps.length === 1 ? "stays" : "stay"} on, and every other allowed action starts off.`
      : "It's the person's own version now: none of its allowed actions was on, and each starts off.";

export const agentInstalls = (ports: InstallPorts) => {
  const installed = Effect.fn("AgentInstalls.installed")(function* (
    ready: ReadyInstall,
  ): Effect.fn.Return<QuarkInstallReply, Thrown> {
    const deps = { running: () => runningNow, state: () => stateNow };
    let runningNow = yield* ports.running;
    let stateNow = yield* ports.state;
    // What ran well before: a package built the same again changes nothing, and
    // nothing restarts. A failed quark's same package starts it again.
    const ranWell = new Set(
      deps
        .state()
        .quarks.filter((quark) => quark.status === "ready")
        .map((quark) => quark.manifest.id),
    );
    const before = new Map(
      deps
        .running()
        .filter((quark) => ranWell.has(quark.manifest.id))
        .map((quark) => [quark.manifest.id, quark]),
    );
    let manifest: QuarkManifest | undefined;
    const outcome = yield* ports.change(
      Effect.tap(ready.install, (built) =>
        Effect.sync(() => {
          manifest = built;
        }),
      ),
    );
    runningNow = yield* ports.running;
    stateNow = yield* ports.state;
    if (!outcome.ok) {
      const { code, message, report } = outcome.problem;
      if (!code) throw new Error(message);
      // The person's way out, in Settings, is another; an agent can replace it.
      if (code === "QUARK_ID_TAKEN")
        return { ok: false, code, message, guidance: REPLACE_GUIDANCE };
      return { ...envelopeOf(outcome.problem, code), ...(report ? { report } : {}) };
    }
    if (!manifest) throw new Error("Nothing was installed");
    const { id, title, version } = manifest;
    const entry = outcome.quarks.installed.find((quark) => quark.id === id);
    // The host runs this package: the change applied to it.
    const applied = deps
      .running()
      .some((quark) => quark.manifest.id === id && quark.revision === entry?.revision);
    const descriptor = deps.state().quarks.find((quark) => quark.manifest.id === id);
    if (applied && (descriptor?.status === "failed" || descriptor?.status === "unavailable")) {
      const problem = problemOf(quarkStartFailed(title, descriptor));
      return {
        ok: false,
        code: "QUARK_START_FAILED",
        message: `${title} installed but didn't start: ${descriptor.detail ?? descriptor.error ?? "no reason given"}`,
        guidance:
          problem.agentGuidance ??
          problem.guidance ??
          "Fix the error, then install it again from the same source.",
      };
    }
    const runs = applied && descriptor?.status === "ready";
    const ran = before.get(id);
    const waiting = runs
      ? ran && ran.revision === entry?.revision
        ? builtTheSame(
            ran.source,
            deps.running().find((quark) => quark.manifest.id === id)?.source ?? ran.source,
          )
        : undefined
      : entry?.enabled === false
        ? "It's turned off in Settings → Quarks; the person turns it on there."
        : undefined;
    const guidance = [ready.replaces && grantsAfter(ready.replaces), waiting]
      .filter(Boolean)
      .join(" ");
    // The consumers it doesn't offer what they were built for: each runs
    // without it, and its calls' refusal says which quark to update.
    const provider = deps.running().find((quark) => quark.manifest.id === id);
    const rebuild = provider
      ? deps
          .running()
          .filter((quark) => misfit(quark.manifest, provider.manifest) !== undefined)
          .map((quark) => quark.manifest.id)
      : [];
    return {
      ok: true,
      quark: {
        id,
        title,
        version,
        source: entry?.source,
        // The parameter shapes as matter_windows gives them, without the schema's own URL.
        views: Object.fromEntries(
          Object.entries(viewsOf(manifest)).map(([name, { title, params }]) => {
            const { $schema: _schema, ...shape } = params;
            return [name, { title, params: shape }];
          }),
        ),
        tools: manifest.operations.map((operation) => operation.name),
        running: runs,
        ...(guidance ? { guidance } : {}),
        ...(rebuild.length ? { rebuild } : {}),
      },
    };
  });
  return Effect.fn("AgentInstalls.ask")(function* (
    request: QuarkInstallRequest,
    context: AskContext,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const readied = yield* readiedInstall(
          ports.installer,
          request,
          context,
          ports.computerName,
        );
        if ("ok" in readied) return readied satisfies QuarkInstallReply;
        return yield* installed(readied);
      }),
    );
  });
};
