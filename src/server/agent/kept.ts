// What main keeps of the agents' conversations: what a window that reloads,
// or a quark's card, reads again, and Matter's messages until written.
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { AgentWaiting, QuarkAgentActivity } from "../../agent/bridge.ts";
import type { AgentAbout } from "../../agent/conversation-news.ts";
import { type AgentAccess, accessOfMode, allowsNoMore } from "../../agent/engines.ts";
import type { QuarkAgentKey, ToAgent } from "../../agent/protocol.ts";
import type { AgentView, SessionView } from "../../agent/view.ts";
import { UNDER_WAY } from "../../contract/computers.ts";
import {
  type HelperConversation,
  type OwnConversation,
  type QuarkConversation,
  type SideConversation,
  targetKey,
} from "../../sdk/conversations.ts";

export type MatterMessage = Extract<ToAgent, { type: "matter" }>;
export type QuarkReport = Extract<ToAgent, { type: "quark-agent-report" }>;
type LinkedView = import("../../agent/linked-trees.ts").LinkedView;
type QuarkView = { owner: QuarkConversation; about: AgentAbout; view: SessionView };
type OwnView = { owner: OwnConversation; name: string; view: SessionView };

export const ownerName = (owner: QuarkAgentKey) => `${owner.installation}/${owner.key}`;
export const sameAgent = (a: QuarkAgentKey, b: QuarkAgentKey) =>
  a.installation === b.installation && a.key === b.key;

const asksOf = (view: SessionView) =>
  view.approvals.length || view.questions.length
    ? { approvals: view.approvals, questions: view.questions }
    : undefined;

/** What a conversation's helpers ask, each by its own address, named by
 * whose it is and its row's words. */
const helpersAsking = (view: SessionView | null | undefined, whose: string): AgentWaiting[] =>
  (view?.helpers ?? []).map(({ address, name, approvals, questions }) => ({
    owner: address,
    name: `${whose} · ${name}`,
    approvals,
    questions,
  }));

/** What the helpers of trees other computers' agents started here ask,
 * each by its own address, named by its row's words, and whose computer
 * started it (`from`), which each page words as it sees it. */
const linkedAsking = (linked: readonly LinkedView[] | undefined): AgentWaiting[] =>
  (linked ?? []).flatMap(({ from, asks }) =>
    asks.map(({ address, name, approvals, questions }) => ({
      owner: address,
      name,
      from,
      approvals,
      questions,
    })),
  );

/** What waits for the person: each quark agent's asks, then each helper's
 * and side question's, then what other computers' agents' helpers ask. */
const waitingOf = (
  quarks: Iterable<QuarkView>,
  own: Iterable<OwnView>,
  matter: SessionView | null | undefined,
  linked: readonly LinkedView[] | undefined,
): AgentWaiting[] => [
  ...[...quarks].flatMap(({ owner, about, view }) => {
    const asked = asksOf(view);
    return [
      ...(asked ? [{ owner, ...about, ...asked }] : []),
      ...helpersAsking(view, `${about.quark.title} · ${about.name}`),
    ];
  }),
  ...helpersAsking(matter, "Matter's agent"),
  ...[...own].flatMap(({ owner, name, view }) => {
    const asked = asksOf(view);
    return asked ? [{ owner, name, ...asked }] : [];
  }),
  ...linkedAsking(linked),
];

/** Each quark agent and its activity. A place in a quark's window shows one
 * conversation: once another agent was opened at it (Code's Edit from here),
 * what the one before left there, a plan or a failed turn, is over. What it
 * still has under way, a schedule's turn, is said, at no place of its own. */
const activityOf = (quarks: Iterable<QuarkView>): QuarkAgentActivity[] => {
  const all = [...quarks];
  const at = ({ owner, about }: QuarkView) =>
    about.opens ? JSON.stringify([owner.installation, about.opens]) : owner;
  const newest = new Map(all.map((each) => [at(each), each]));
  return all.map((each) => {
    const { activity } = each.view;
    const { opens, ...about } = each.about;
    const there = newest.get(at(each)) === each;
    const stands = activity && (there || UNDER_WAY.has(activity.state));
    return {
      owner: each.owner,
      ...about,
      ...(there ? (opens ? { opens } : {}) : { replaced: true as const }),
      engine: each.view.engine,
      ...(stands ? { activity } : {}),
    };
  });
};

/** Effective known access of a linked helper: takes a pending/applying narrower
 * mode at once so downgrading an engine with `liveChoices: false` (e.g. Codex)
 * mid-turn narrows quarks immediately, and fails closed while the engine is
 * held for a mode choice (`needsAccess`, `needsChoice` on mode, `MODE_REFUSED`,
 * or a failed narrower choice). When narrowed to Asks before the engine itself
 * switched (`choice.value !== mode.current`), returns `undefined` so quarks
 * don't skip their card assuming the engine already asked. */
function linkedHelperAccess(seen: SessionView): AgentAccess | undefined {
  if (
    seen.connection.state === "needsAccess" ||
    (seen.connection.state === "needsChoice" && seen.connection.option === "mode") ||
    (seen.connection.state === "failed" && seen.connection.problem.code === "MODE_REFUSED")
  )
    return undefined;
  const mode = seen.mode;
  if (!mode) return undefined;
  const current = accessOfMode(seen.engine, mode.current);
  const choice = mode.choice;
  if (!choice || choice.value === mode.current) return current;
  // Never widen before the engine applies the choice.
  if (!allowsNoMore(seen.engine, choice.value, mode.current)) return current;
  // A failed downgrade fails closed until another mode is chosen and applied.
  if (choice.state === "failed") return undefined;
  const pending = accessOfMode(seen.engine, choice.value);
  return pending === "asks" ? undefined : pending;
}

export const makeKept = Effect.fn("Agent.kept")(function* () {
  /** Matter's agent's last view; none while no agent process runs. */
  const view = yield* SubscriptionRef.make<AgentView | null>(null);
  const quarkViews = yield* Ref.make<ReadonlyMap<string, QuarkView>>(new Map());
  /** What Matter's agent's side questions last said of their state, by address. */
  const ownViews = yield* Ref.make<ReadonlyMap<string, OwnView>>(new Map());
  /** Known access of helpers running here for another computer's tree, by
   * targetKey; absent when read-only, plan, unknown or closed. Held apart from
   * `ownViews` so `waitingOf` doesn't list a helper's asks twice. */
  const helperAccess = yield* Ref.make<ReadonlyMap<string, AgentAccess>>(new Map());
  /** The folder each side question open now works in, by its ID. */
  const sides = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const waiting = yield* SubscriptionRef.make<AgentWaiting[]>([]);
  const activity = yield* SubscriptionRef.make<QuarkAgentActivity[]>([]);
  /** Matter's messages to its agent, by ID, until the agent process says each
   * is written: one that ends first gives them to the next. */
  const reports = yield* Ref.make<ReadonlyMap<string, MatterMessage>>(new Map());
  /** Matter's messages to quarks' agents, by agent and ID, until written. */
  const quarkReports = yield* Ref.make<ReadonlyMap<string, QuarkReport>>(new Map());

  /** What waits and who works, after a view changed: most changes are words
   * streaming, and what waits, and the window, stay as they are. */
  const changed = Effect.gen(function* () {
    const quarks = (yield* Ref.get(quarkViews)).values();
    const agentView = yield* SubscriptionRef.get(view);
    const nowWaiting = waitingOf(
      quarks,
      (yield* Ref.get(ownViews)).values(),
      agentView?.session,
      agentView?.linked,
    );
    // Plain data compared by value: it stringifies.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    if (JSON.stringify(nowWaiting) !== JSON.stringify(yield* SubscriptionRef.get(waiting)))
      yield* SubscriptionRef.set(waiting, nowWaiting);
    const nowActivity = activityOf((yield* Ref.get(quarkViews)).values());
    // Names, engines and state changes matter even while the same agents work.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    if (JSON.stringify(nowActivity) !== JSON.stringify(yield* SubscriptionRef.get(activity)))
      yield* SubscriptionRef.set(activity, nowActivity);
  });
  const without = <V>(map: ReadonlyMap<string, V>, drop: (key: string, value: V) => boolean) =>
    new Map([...map].filter(([key, value]) => !drop(key, value)));

  return {
    view,
    /** Matter's agent's view changed: what its helpers ask may have. */
    seen: changed,
    waiting,
    activity,
    reports,
    quarkReports,
    /** How an agent lets itself work now, by its session's mode: Matter's
     * agent's, before it has a session, by the person's choice; a quark's
     * agent's while it is open. Plan mode, a mode Matter doesn't know, no
     * choice yet, or an agent it can't see asks before each change. */
    accessOf: (conversation: "matter" | QuarkAgentKey) =>
      Effect.gen(function* (): Effect.fn.Return<AgentAccess> {
        const matter = yield* SubscriptionRef.get(view);
        const session =
          conversation === "matter"
            ? matter?.session
            : (yield* Ref.get(quarkViews)).get(ownerName(conversation))?.view;
        if (!session) return (conversation === "matter" && matter?.access) || "asks";
        return (session.mode && accessOfMode(session.engine, session.mode.current)) || "asks";
      }),
    /** The mode an agent works in now, as its engine names it
     * (`claude:plan`), where `accessOf` reads Plan and Asks alike: what a
     * card it raised is bound to. Matter's agent before it has a session, by
     * the person's choice; none known, `unknown`. */
    modeOf: (conversation: "matter" | QuarkAgentKey) =>
      Effect.gen(function* () {
        const matter = yield* SubscriptionRef.get(view);
        const session =
          conversation === "matter"
            ? matter?.session
            : (yield* Ref.get(quarkViews)).get(ownerName(conversation))?.view;
        if (session?.mode) return `${session.engine}:${session.mode.current}`;
        if (conversation === "matter" && matter?.access) return `chosen:${matter.access}`;
        return "unknown";
      }),
    /** The known access of a linked helper running here, or undefined when
     * read-only, plan, unknown or not yet seen. */
    helperAccessOf: (helper: HelperConversation) =>
      Effect.map(Ref.get(helperAccess), (now) => now.get(targetKey(helper))),
    quarkView: (owner: QuarkConversation, about: AgentAbout, seen: SessionView) =>
      Ref.update(quarkViews, (now) =>
        new Map(now).set(ownerName(owner), { owner, about, view: seen }),
      ).pipe(Effect.andThen(changed)),
    // A helper's asks wait through its parent's view, which names it; for a
    // linked helper of another computer's tree, keep only its access mode.
    // Answers whether a linked helper's stored access changed.
    ownView: (owner: OwnConversation, seen: SessionView): Effect.Effect<boolean> => {
      if (owner.kind === "helper") {
        if (owner.parent.kind !== "computer") return Effect.succeed(false);
        const key = targetKey(owner);
        const next = linkedHelperAccess(seen);
        return Ref.modify(helperAccess, (now) => {
          if (now.get(key) === next) return [false, now] as const;
          const copy = new Map(now);
          if (next === undefined) copy.delete(key);
          else copy.set(key, next);
          return [true, copy] as const;
        });
      }
      return Ref.update(ownViews, (now) =>
        new Map(now).set(targetKey(owner), { owner, name: "Side question", view: seen }),
      ).pipe(Effect.andThen(changed), Effect.as(false));
    },
    /** Closed linked helpers: drop their stored access. Answers whether any
     * stored entry was removed. */
    forgetHelpers: (helpers: readonly HelperConversation[]): Effect.Effect<boolean> => {
      if (helpers.length === 0) return Effect.succeed(false);
      const keys = new Set(helpers.map(targetKey));
      return Ref.modify(helperAccess, (now) => {
        let removed = false;
        const copy = new Map(now);
        for (const key of keys) if (copy.delete(key)) removed = true;
        return [removed, removed ? copy : now] as const;
      });
    },
    /** A side question that went: nothing it asked waits any more. */
    forgetOwn: (owner: OwnConversation) =>
      Effect.gen(function* () {
        const key = targetKey(owner);
        if (!(yield* Ref.get(ownViews)).has(key)) return;
        yield* Ref.update(ownViews, (now) => without(now, (each) => each === key));
        yield* changed;
      }),
    /** A quark's agent deleted: it says nothing more. */
    forgetAgent: (owner: QuarkAgentKey) =>
      Ref.update(quarkViews, (now) => without(now, (key) => key === ownerName(owner))).pipe(
        Effect.andThen(changed),
      ),
    /** An installation's agents closed: nothing of theirs waits for the person. */
    forgetQuark: (installation: string) =>
      Ref.update(quarkViews, (now) =>
        without(now, (_, entry) => entry.owner.installation === installation),
      ).pipe(Effect.andThen(changed)),
    sideOpened: (side: string, folder: string) =>
      Ref.update(sides, (now) => new Map(now).set(side, folder)),
    sideClosed: (side: string) => Ref.update(sides, (now) => without(now, (each) => each === side)),
    sideFolder: (side: SideConversation) => Effect.map(Ref.get(sides), (now) => now.get(side.side)),
    /** The agent process ended: its side questions, what they and its quark
     * agents asked, and its view, ended with it. */
    processEnded: Effect.gen(function* () {
      yield* Ref.set(sides, new Map());
      yield* Ref.set(ownViews, new Map());
      yield* Ref.set(helperAccess, new Map());
      yield* Ref.set(quarkViews, new Map());
      yield* changed;
      yield* SubscriptionRef.set(view, null);
    }),
    /** Matter's messages to quarks' agents that `gone` names, which no agent is left to take. */
    dropQuarkReports: (gone: (report: QuarkReport) => boolean) =>
      Effect.gen(function* () {
        const dropped = [...(yield* Ref.get(quarkReports)).values()].filter(gone);
        yield* Ref.update(quarkReports, (now) => without(now, (_, report) => gone(report)));
        return dropped;
      }),
  };
});
export type Kept = Effect.Success<ReturnType<typeof makeKept>>;
