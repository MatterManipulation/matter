import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { SubagentNoWorktree } from "../agent/subagent-failures.ts";
import { type CallTarget, idOf } from "../contract/quark-identity.ts";
import type { AgentForkPlace } from "../sdk/agents.ts";
import { Copies, Shell } from "../sdk/backend/services.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { copyOpenedSchema, copyPlanSchema } from "../sdk/copies-schema.ts";
import type { JsonValue } from "../sdk/json.ts";
import { serviceAddress } from "../sdk/routes.ts";
import { shellRoute, shellServing } from "../sdk/shell-hook.ts";
import { forkPlaceSchema } from "./agents-broker.ts";
import type { Asker } from "./call-options.ts";
import type { QuarkSlots } from "./quark-slot.ts";
import type { QuarkStates } from "./quark-states.ts";
import type { Router } from "./router.ts";

/** What the person asks, whose requests are theirs. */
export const PERSON: Asker = Effect.succeed({ kind: "person" });

class ForkInvalidPlace extends matterFailure<ForkInvalidPlace>()("FORK_INVALID_PLACE", {
  message: "The new chat couldn't open where the quark requested.",
  agentGuidance: `The quark returned an invalid fork place.`,
}) {}
class ForkQuarkNotRunning extends matterFailure<ForkQuarkNotRunning>()("QUARK_NOT_RUNNING", {
  message: "Its quark isn't running.",
  guidance: "Fork once it runs.",
}) {}
class CopyQuarkNotRunning extends matterFailure<CopyQuarkNotRunning>()("QUARK_NOT_RUNNING", {
  message: "The quark that keeps its worktree isn't running.",
  guidance: "Send it again once the quark runs.",
}) {}
class CopyAnswerInvalid extends matterFailure<CopyAnswerInvalid>()("COPY_ANSWER_INVALID", {
  fields: { title: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} gave no worktree a subagent can work in.`,
}) {}
class ShellUnavailable extends matterFailure<ShellUnavailable>()("SHELL_UNAVAILABLE", {
  message: "No quark that runs commands is on.",
  guidance: "Turn one on in Settings → Quarks.",
}) {}
/** `titles`: the quarks that run commands, as the person knows them. */
class ShellAmbiguous extends matterFailure<ShellAmbiguous>()("SHELL_AMBIGUOUS", {
  fields: { titles: Schema.Array(Schema.String) },
  unsent: ["titles"],
  message: ({ titles }) =>
    `More than one quark runs commands: ${new Intl.ListFormat("en", {
      type: "conjunction",
    }).format(titles)}.`,
  guidance: "Keep only one of them on in Settings → Quarks.",
}) {}

/**
 * Matter's own calls into quarks, through the one gate (`Router.into`): a
 * quark's gluons, the fork of one of its agents, its agents' subagents'
 * worktrees, and the shell code the person runs.
 */
export const makeMatterCalls = (
  into: Router["Service"]["into"],
  states: QuarkStates["Service"],
  slots: QuarkSlots["Service"],
) => {
  const fail = <A = never>(error: Error): Effect.Effect<A, Error> => Effect.fail(error);
  const gluons = (target: CallTarget, member: "find" | "describe", input: unknown) =>
    Effect.gen(function* () {
      const quarkId = idOf(target);
      const of = (kind: string, ask: JsonValue) =>
        into(
          target,
          { service: serviceAddress(quarkId, { name: `gluons-${kind}` }), member, input: ask },
          false,
        );
      if (member === "describe") {
        const { kind, id } = input as { kind: string; id: string };
        return yield* of(kind, { id });
      }
      const { query, limit } = input as { query?: string; limit: number };
      const kinds = Object.keys(
        (yield* states.raw).quarks.find((quark) => quark.manifest.id === quarkId)?.manifest
          .gluons ?? {},
      );
      const pages = yield* Effect.forEach(
        kinds,
        (kind) =>
          Effect.map(of(kind, { ...(query === undefined ? {} : { query }), limit }), (answer) => {
            const page = answer as { items: { id: string; title: string }[]; more: boolean };
            return { more: page.more, items: page.items.map((item) => ({ kind, ...item })) };
          }),
        { concurrency: "unbounded" },
      );
      const items = pages.flatMap((page) => page.items);
      return {
        items: items.slice(0, limit),
        more: items.length > limit || pages.some((page) => page.more),
      };
    });

  /** The quark of `installation`, while its process runs. */
  const runningOf = (installation: string) =>
    Effect.gen(function* () {
      for (const slot of yield* slots.all) {
        const quark = yield* Ref.get(slot.quark);
        const phase = yield* SubscriptionRef.get(slot.phase);
        if (
          quark.installation === installation &&
          "process" in phase &&
          !(yield* Deferred.isDone(phase.process.ended))
        )
          return quark;
      }
      return undefined;
    });

  /** One member of `Copies`, asked of the quark of `installation`. */
  const copies = <A>(
    installation: string,
    member: "plan" | "open",
    input: JsonValue,
    output: Schema.Codec<A, unknown>,
  ): Effect.Effect<A, Error> =>
    Effect.gen(function* () {
      const quark = yield* runningOf(installation);
      if (!quark) return yield* fail(new CopyQuarkNotRunning());
      const { id, title, services } = quark.manifest;
      const service = serviceAddress(id, { name: Copies.plan.service });
      if (!services?.[service]) return yield* fail(new SubagentNoWorktree());
      const answer = yield* into(id, { service, member, input }, false, { matter: true });
      const parsed = Schema.decodeUnknownResult(output, { onExcessProperty: "error" })(answer);
      return Result.isSuccess(parsed)
        ? parsed.success
        : yield* fail<A>(new CopyAnswerInvalid({ title }));
    });

  return {
    gluons,
    askFork: (installation, fork, placed) =>
      Effect.gen(function* () {
        const quark = yield* runningOf(installation);
        if (!quark) return yield* fail<AgentForkPlace>(new ForkQuarkNotRunning());
        const answer = yield* into(
          quark.manifest.id,
          { service: `${quark.manifest.id}.forks`, member: "fork", input: { ...fork } },
          false,
          { matter: true },
        );
        const parsed = Schema.decodeUnknownResult(forkPlaceSchema, {
          onExcessProperty: "error",
        })(answer);
        if (!Result.isSuccess(parsed)) return yield* fail<AgentForkPlace>(new ForkInvalidPlace());
        placed?.(parsed.success);
        return parsed.success;
      }),
    copies: {
      plan: (installation, ask) => copies(installation, "plan", { ...ask }, copyPlanSchema),
      open: (installation, copy) => copies(installation, "open", { copy }, copyOpenedSchema),
    },
    runShell: (code, folder) =>
      Effect.gen(function* () {
        const serving = shellServing((yield* states.raw).quarks);
        if (serving.kind === "none") return yield* fail(new ShellUnavailable());
        if (serving.kind === "several")
          return yield* fail(
            new ShellAmbiguous({ titles: serving.quarks.map((quark) => quark.manifest.title) }),
          );
        const { id } = serving.quark.manifest;
        const input: typeof Shell.run.input.Type = { code, folder };
        yield* into(id, { service: shellRoute(id), member: Shell.run.member, input }, false, {
          matter: true,
          asker: PERSON,
        });
      }),
  } satisfies Pick<Router["Service"], "gluons" | "askFork" | "copies" | "runShell">;
};
