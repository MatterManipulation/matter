import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { identityKey, identityOf, type QuarkIdentity } from "../contract/quark-identity.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { QuarkSecrets } from "../home/secrets.ts";
import type { SecretAsk } from "../quark-host/matter-tools/asks.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { SetupNeeds } from "../quark-host/setup-needs.ts";
import { declaredSecret, type SecretDeclaration } from "../sdk/build/manifest.ts";
import { type ConfirmationInput, refusalFor } from "../sdk/confirmations.ts";
import type { SecretAskReply } from "../sdk/secret-requests.ts";
import type { AskContext } from "./agent-asks.ts";
import { Confirmations } from "./confirmations.ts";
import { MainNews } from "./main-news.ts";

/** Matter's card asking the person for `key`, which its quark declares (by
 * key, or the family's prefix it starts with), under its quark's name: its
 * title and description, a family member's exact key, which tells two of a
 * family apart, and a field that hides what they type, which only an
 * approval carries back, to main. */
export const secretCard = (secret: SecretDeclaration, key: string): ConfirmationInput => ({
  title: `Set ${secret.title}`,
  summary: secret.description,
  rows: "prefix" in secret ? [{ label: "Name", value: key }] : [],
  input: { label: secret.title, secret: true },
  confirmLabel: "Save",
});

/** What the agent hears when the quark it asked for went or changed meanwhile. */
const changedReply = (title: string): SecretAskReply => ({
  ok: false,
  code: "QUARK_CHANGED",
  message: `${title} was removed or replaced before the person's answer was saved; nothing was saved.`,
  guidance: "Ask again if the installed quark still needs it.",
});
/** The quark changed once its save had begun: whether the value reached the
 * store isn't known here, so nothing is said of it. */
const changedWhileSaving = (title: string): SecretAskReply => ({
  ok: false,
  code: "QUARK_CHANGED",
  message: `${title} was removed or replaced while the person's answer was being saved.`,
  guidance: "Ask again if the installed quark still needs it.",
});

/** What a request is bound to: the quark exactly as the person is shown it, and the key. */
export type BoundSecret = QuarkIdentity & { key: string };
type Bound = BoundSecret;
/** A request open now: what closes it, and what says it has settled, its write included. */
interface Open {
  readonly bound: Bound;
  readonly closing: Deferred.Deferred<void>;
  readonly done: Deferred.Deferred<void>;
  /** Asking until its save begins, or until its quark's change closes it
   * first: whichever comes first decides what the agent is told. */
  readonly phase: Ref.Ref<"asking" | "saving" | "closed">;
}

/** Whether `quarks` still hold the quark a request is bound to, declaring its key. */
const holds = (quarks: readonly InstalledQuark[], bound: Bound) =>
  quarks.some(
    (quark) =>
      quark.manifest.id === bound.id &&
      quark.installation === bound.installation &&
      quark.revision === bound.revision &&
      declaredSecret(quark.manifest.secrets, bound.key),
  );

/**
 * An agent's `matter_secret_request`: the person types one of a quark's
 * declared secrets into Matter's own card, which only Matter's window answers,
 * and main saves it to that installation's store. A request is bound
 * to `{ id, installation, revision, key }` as it was asked: a quark removed or
 * replaced before the person's answer is saved gets nothing, and its card
 * closes. A change of quarks goes `across` the requests first: those it
 * replaces or removes stop, their writes settle, and none binds to such a
 * quark until the host runs the new set, so no answer is saved past the
 * revision the person answered for. The value goes from the card to main to
 * the store alone; the agent hears only that it was set, refused or cancelled.
 */
export const makeAgentSecrets = Effect.fn("AgentSecrets.make")(function* <S>(ports: {
  /** Every installed quark, on or off, as main holds them now. */
  readonly installed: Effect.Effect<readonly InstalledQuark[]>;
  /** Saves the value for exactly `secret`'s revision, whose process alone
   * hears the key; interrupted, it writes nothing it hasn't committed. */
  readonly store: (secret: BoundSecret, value: string) => Effect.Effect<void, S>;
}) {
  const open = yield* Ref.make<ReadonlySet<Open>>(new Set());
  /** The set a change is taking the host to, while it does. */
  const changing = yield* Ref.make<readonly InstalledQuark[] | undefined>(undefined);
  /** Whether a request is bound to a quark the host runs, and still will once a change is done. */
  const current = Effect.fn("AgentSecrets.current")(function* (bound: Bound) {
    const next = yield* Ref.get(changing);
    return holds(yield* ports.installed, bound) && (!next || holds(next, bound));
  });
  const closeWhere = (gone: (bound: Bound) => boolean) =>
    Effect.gen(function* () {
      const leaving = [...(yield* Ref.get(open))].filter(({ bound }) => gone(bound));
      for (const { closing } of leaving) yield* Deferred.succeed(closing, undefined);
      return leaving;
    });

  /** The card, and the value saved once the person answers it. */
  const answered = Effect.fn("AgentSecrets.answered")(function* (
    entry: InstalledQuark,
    secret: SecretDeclaration,
    bound: Bound,
    context: AskContext,
    phase: Open["phase"],
  ) {
    const { title } = entry.manifest;
    const confirmations = yield* Confirmations;
    const caller = context.asker ? yield* context.asker : undefined;
    let waited = false;
    const outcome = yield* confirmations.ask(
      secretCard(secret, bound.key),
      { id: entry.manifest.id, title, installation: entry.installation },
      caller,
      () => {
        waited = true;
        context.turns?.("asking");
      },
    );
    if (waited) context.turns?.(outcome.decision);
    // Checked again as it is saved: the value goes to exactly the quark the person was shown.
    if (!(yield* current(bound))) return changedReply(title);
    const refusal = refusalFor(outcome, `${title}'s ${secret.title}`);
    if (refusal) return refusal;
    // Matter's card takes no approval of an input without its value.
    if (!outcome.inputValue)
      return yield* Effect.die(new Error("A confirmed secret came without its value"));
    // Its quark's change closed it just now: nothing is saved.
    const saving = yield* Ref.modify(phase, (now) =>
      now === "closed" ? [false, now] : [true, "saving" as const],
    );
    if (!saving) return changedReply(title);
    yield* ports.store(bound, outcome.inputValue);
    return { ok: true, set: bound.key } satisfies SecretAskReply;
  });

  return {
    ask: Effect.fn("AgentSecrets.ask")(function* ({ quark, key }: SecretAsk, context: AskContext) {
      const entry = (yield* ports.installed).find((one) => one.manifest.id === quark);
      if (!entry)
        return {
          ok: false,
          code: "UNKNOWN_QUARK",
          message: `No quark ${quark} is installed.`,
          guidance: "Name an installed quark by its ID.",
        } satisfies SecretAskReply;
      const { title, secrets = [] } = entry.manifest;
      const secret = declaredSecret(secrets, key);
      if (!secret)
        return {
          ok: false,
          code: "SECRET_UNDECLARED",
          message: `${title} declares no secret ${key}.`,
          guidance: secrets.length
            ? `Its secrets: ${secrets.map((one) => ("key" in one ? one.key : `${one.prefix}*`)).join(", ")}.`
            : "It declares none.",
        } satisfies SecretAskReply;
      const bound: Bound = { ...identityOf(entry), key };
      if (!(yield* current(bound))) return changedReply(title);
      const request: Open = {
        bound,
        closing: yield* Deferred.make<void>(),
        done: yield* Deferred.make<void>(),
        phase: yield* Ref.make<"asking" | "saving" | "closed">("asking"),
      };
      yield* Ref.update(open, (now) => new Set(now).add(request));
      // The quark changing closes its card, and stops a write not yet
      // committed; once a save began, whether it committed isn't known.
      const closed = Effect.andThen(
        Deferred.await(request.closing),
        Ref.modify(request.phase, (now) =>
          now === "saving"
            ? [changedWhileSaving(title), now]
            : [changedReply(title), "closed" as const],
        ),
      );
      return yield* Effect.raceFirst(
        closed,
        answered(entry, secret, bound, context, request.phase),
      ).pipe(
        Effect.ensuring(
          Effect.andThen(
            Ref.update(open, (now) => new Set([...now].filter((each) => each !== request))),
            Deferred.succeed(request.done, undefined),
          ),
        ),
      );
    }),
    /** The host taking `next` (`take`), with the requests it leaves behind
     * stopped first: a write already past its last check commits, and its
     * notice reaches the revision it was answered for, before any other runs. */
    across: <T, E>(next: readonly InstalledQuark[], take: Effect.Effect<T, E>) =>
      Effect.gen(function* () {
        yield* Ref.set(changing, next);
        const leaving = yield* closeWhere((bound) => !holds(next, bound));
        for (const { done } of leaving) yield* Deferred.await(done);
        return yield* take;
      }).pipe(Effect.ensuring(Ref.set(changing, undefined))),
    /** The quarks installed now: a card whose quark went, or changed, closes. */
    changed: (quarks: readonly InstalledQuark[]) =>
      Effect.asVoid(closeWhere((bound) => !holds(quarks, bound))),
  };
});

/** The secrets agents ask the person for, saved to each installation's
 * store; the running process of exactly that revision hears the key first,
 * in the save's turn, and its setup needs follow once the store is read. */
export class AgentSecrets extends Context.Service<
  AgentSecrets,
  Effect.Success<ReturnType<typeof makeAgentSecrets<SecretSaveFailure>>>
>()("@matter/AgentSecrets") {
  static readonly layer = Layer.effect(
    AgentSecrets,
    Effect.gen(function* () {
      const states = yield* QuarkStates;
      const secrets = yield* QuarkSecrets;
      const news = yield* MainNews;
      const needs = yield* SetupNeeds;
      return yield* makeAgentSecrets({
        installed: Ref.get(states.installed),
        store: (secret, value) =>
          Effect.andThen(
            secrets.set(secret.installation, secret.key, value),
            Effect.andThen(
              news.secretSets.tell(identityKey(secret), secret.key),
              needs.refresh(secret),
            ),
          ),
      });
    }),
  );
}

type SecretSaveFailure = Effect.Error<ReturnType<QuarkSecrets["Service"]["set"]>>;
