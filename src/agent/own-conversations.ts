import { randomBytes } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberHandle from "effect/FiberHandle";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import { type ConversationFiles, loadEngine } from "../home/conversation-files.ts";
import { helperFiles } from "../home/helpers.ts";
import { inHomeFiles } from "../home/home-files.ts";
import { removeSide, removeSides, sideFiles } from "../home/sides.ts";
import type { Entry, Transcript } from "../home/transcript.ts";
import {
  type HelperConversation,
  type HelperTree,
  type OwnConversation,
  type ParentConversation,
  sameTree,
  targetKey,
} from "../sdk/conversations.ts";
import type { CutOffKind } from "../sdk/cut-off.ts";
import { type Conversation, makeConversation } from "./conversation.ts";
import { type ConversationDelivery, deliver } from "./conversation-delivery.ts";
import type { ConversationError } from "./conversation-failures.ts";
import {
  HelperFixed,
  OwnConversationGone,
  SideEngineFixed,
  SideReadOnly,
  SideUnavailable,
} from "./conversation-failures.ts";
import {
  type ConversationFeed,
  type FeedNews,
  makeConversationFeed,
  windowRequest,
} from "./conversation-feed.ts";
import type { MatterSnapshot } from "./conversation-news.ts";
import type { EngineSession } from "./engine-session.ts";
import type { EngineId } from "./engines.ts";
import { lastCheckpoint, makeFork } from "./forks.ts";
import type { ConversationItem } from "./protocol.ts";
import { answeredOf, settledOf } from "./public-agent.ts";
import type { SessionHooks } from "./quark-sessions.ts";
import { sessionShown } from "./view.ts";

/** A conversation a fork or a side question is made from, as its holder
 * reads it now: Matter's agent's, or a quark's agent's. */
export interface Parent {
  conversation: ParentConversation;
  title: string;
  files: ConversationFiles;
  entries: readonly Entry[];
  /** The folder its agent works in. */
  folder: string;
  /** Its agent starts without that folder's setup (`SessionStart.untrustedFolder`),
   * and so neither does a side question of it. */
  untrustedFolder?: true;
}

interface Deps {
  home: string;
  emitMs: number;
  /** The conversation's session on `engine`, as `sessionOn` makes it. */
  make(
    conversation: OwnConversation,
    engine: EngineId,
    of: {
      journal: Transcript;
      files: ConversationFiles;
      hooks: SessionHooks;
      folder: string;
      /** The copy that folder is, for a helper that works in one. */
      copy?: string;
      /** It starts without that folder's setup, as its parent's agent does. */
      untrustedFolder?: true;
      scope: Scope.Scope;
    },
  ): Effect.Effect<EngineSession, ConversationError>;
  /** News of one of them, for main to pass to its window. */
  changed(
    conversation: OwnConversation,
    change: Omit<MatterSnapshot, "entries" | "places" | "told"> & FeedNews,
  ): void;
  /** Where a helper works: the copy its record names, else its parent's folder. */
  helperPlace(
    helper: HelperConversation,
  ): Effect.Effect<{ folder: string; copy?: string; untrustedFolder?: true }, ConversationError>;
  /** A helper that doesn't open, read from what is kept of it
   * (`LinkedTrees.reading`); undefined for one that opens. */
  reading(helper: HelperConversation): Effect.Effect<MatterSnapshot | undefined, ConversationError>;
  /** The person chose a helper's mode in its box (`Helpers.chosenMode`). */
  helperMode(helper: HelperConversation, mode: string): Effect.Effect<void, ConversationError>;
  /** A helper's conversation changed, as its news says (`Helpers.heard`). */
  helperChanged(helper: HelperConversation): Effect.Effect<void>;
  /** How long a helper settled with its engine open waits before it rests. */
  restMs: number;
  log(text: string): void;
}

interface Held {
  scope: Scope.Closeable;
  conversation: Conversation<EngineSession>;
  feed: ConversationFeed;
  /** The folder it works in, as its record says. */
  folder: string;
  /** A helper's rest, once it is settled for `restMs`. */
  resting: FiberHandle.FiberHandle;
}

/** What a side question's engine hears when it proposes a plan. */
export const SIDE_PLAN =
  "Matter declined this plan: a side question only answers, and nothing here carries a plan out.";
/** What a side question hears before its first prompt, in Matter's voice. */
export const SIDE_TOLD =
  "This is a side question in Matter: Matter's tools aren't available here, so answer from what you can read.";

/**
 * The conversations Matter holds beside the ones it lists: side questions,
 * disposable read-only forks of another conversation, in the engine's
 * read-only mode, with no tools of Matter's, whose files go when they close
 * (and any a crash left as this process starts); and helpers, which an
 * agent started on any engine, kept with their parent's files and
 * closed with their parent. Each is held here by its address once something
 * addresses it, on the engine it was made on, and closed with the agent
 * process. A helper rests as a quark's agent does: its engine ends once it
 * has been settled a while, and starts again with its next message.
 */
export const makeOwnConversations = Effect.fn("OwnConversations.make")(function* (deps: Deps) {
  const inHome = yield* inHomeFiles;
  const scope = yield* Effect.scope;
  const held = yield* Ref.make(new Map<string, Deferred.Deferred<Held, ConversationError>>());
  /** Each folder is the parent's at creation, as its agent works there.
   * Another process's side is gone. */
  const folders = yield* Ref.make(new Map<string, { folder: string; untrustedFolder?: true }>());
  /** Each address held, by its key. */
  const addresses = new Map<string, OwnConversation>();
  /** Closed side questions never open again; IDs aren't reused. */
  const gone = yield* Ref.make(new Set<string>());
  const missing = () => new OwnConversationGone({});
  const start = () => removeSides(deps.home);
  const side = Effect.fn("OwnConversations.side")(function* (parent: Parent) {
    const turn = lastCheckpoint(parent.entries);
    if (!turn) return yield* Effect.fail(new SideUnavailable({}));
    const id = randomBytes(16).toString("hex");
    yield* inHome(makeFork({ parent, turn, child: sideFiles(deps.home, id), readOnly: true })).pipe(
      Effect.onError(() => removeSide(deps.home, id).pipe(Effect.ignore)),
    );
    yield* Ref.update(folders, (all) =>
      new Map(all).set(id, {
        folder: parent.folder,
        ...(parent.untrustedFolder ? { untrustedFolder: parent.untrustedFolder } : {}),
      }),
    );
    return { kind: "side", side: id } satisfies OwnConversation;
  });
  /** Where a conversation works and keeps its files. */
  const placeOf = Effect.fn("OwnConversations.placeOf")(function* (address: OwnConversation) {
    if (address.kind === "helper")
      return { ...(yield* deps.helperPlace(address)), files: helperFiles(deps.home, address) };
    const place = (yield* Ref.get(folders)).get(address.side);
    return place
      ? { ...place, copy: undefined, files: sideFiles(deps.home, address.side) }
      : undefined;
  });
  const open = Effect.fn("OwnConversations.open")(function* (address: OwnConversation) {
    const place = yield* placeOf(address);
    if (!place) return yield* Effect.fail(missing());
    const { folder, copy, untrustedFolder, files } = place;
    const engine = yield* inHome(loadEngine(files));
    if (!engine) return yield* Effect.fail(missing());
    const ownerScope = yield* Scope.fork(scope);
    return yield* Effect.gen(function* () {
      const ready = yield* Ref.make<Held | undefined>(undefined);
      const feed = yield* makeConversationFeed({
        emitMs: deps.emitMs,
        session: () => ready.ref.current?.conversation.session,
        emit: (news) =>
          Effect.gen(function* () {
            const open = yield* Ref.get(ready);
            if (!open) return;
            const state = yield* stateOf(open);
            deps.changed(address, { ...news, ...state });
            if (address.kind !== "helper") return;
            yield* rest(open, state.settled);
            yield* deps.helperChanged(address);
          }),
      });
      const hooks: SessionHooks = {
        entries: feed.entries,
        changed: feed.changed,
        kept: feed.settle,
        reported: feed.settle,
        beforeTurn: (engine) => conversation.selection.beforeTurn(engine),
      };
      const conversation: Conversation<EngineSession> = yield* inHome(
        makeConversation({
          files,
          make: (engine, journal, scope) =>
            deps.make(address, engine, {
              journal,
              files,
              hooks,
              folder,
              ...(copy === undefined ? {} : { copy }),
              ...(untrustedFolder ? { untrustedFolder } : {}),
              scope,
            }),
          changed: hooks.changed,
          apply: (engine) => conversation.move(engine),
        }),
      );
      yield* conversation.move(engine);
      const resting = yield* FiberHandle.make();
      const open = { conversation, feed, folder, scope: ownerScope, resting };
      yield* Ref.set(ready, open);
      yield* feed.resume();
      return open;
    }).pipe(
      Scope.provide(ownerScope),
      Effect.onError(() => Scope.close(ownerScope, Exit.void)),
    );
  });
  /** The first caller owns one acquisition; all later callers share its result. */
  const hold = Effect.fn("OwnConversations.hold")(function* (address: OwnConversation) {
    const key = targetKey(address);
    addresses.set(key, address);
    const pending = yield* Effect.gen(function* () {
      const selected = yield* Ref.modify(
        held,
        (
          all,
        ): readonly [
          (
            | { kind: "gone" }
            | { kind: "held" | "opening"; done: Deferred.Deferred<Held, ConversationError> }
          ),
          Map<string, Deferred.Deferred<Held, ConversationError>>,
        ] => {
          if (gone.ref.current.has(key)) return [{ kind: "gone" as const }, all];
          const existing = all.get(key);
          if (existing) return [{ kind: "held" as const, done: existing }, all];
          const done = Deferred.makeUnsafe<Held, ConversationError>();
          return [{ kind: "opening" as const, done }, new Map(all).set(key, done)];
        },
      );
      if (selected.kind === "gone") return yield* Effect.fail(missing());
      const { done } = selected;
      if (selected.kind === "opening")
        yield* open(address).pipe(
          Effect.onError(() =>
            Ref.update(held, (all) => {
              const next = new Map(all);
              if (next.get(key) === done) next.delete(key);
              return next;
            }),
          ),
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.forkIn(scope),
        );
      return done;
    }).pipe(Effect.uninterruptible);
    return yield* Deferred.await(pending);
  });
  /** The session of the conversation at `address`, held from here on. */
  const sessionOf = Effect.fn("OwnConversations.sessionOf")(function* (address: OwnConversation) {
    return yield* (yield* hold(address)).conversation.chosen();
  });
  const snapshot = Effect.fn("OwnConversations.snapshot")(function* (address: OwnConversation) {
    // A helper whose tree is closed is read, never opened.
    const kept = address.kind === "helper" ? yield* deps.reading(address) : undefined;
    if (kept) return kept;
    const open = yield* hold(address);
    yield* open.conversation.chosen();
    return yield* Effect.gen(function* () {
      const session = open.conversation.session;
      if (!session) return yield* Effect.die(new Error("A side question has no session"));
      const entries = yield* session.transcript();
      return { ...(yield* open.feed.at(entries)), ...(yield* stateOf(open)), entries };
    }).pipe(Effect.provideService(References.PreventSchedulerYield, true));
  });
  const deliverTo = Effect.fn("OwnConversations.deliver")(function* (
    address: OwnConversation,
    item: ConversationItem,
  ): Effect.fn.Return<ConversationDelivery, ConversationError> {
    // The person's pick of a helper's mode, from its box: its mode from here.
    if (address.kind === "helper" && item.kind === "act" && item.act.op === "set-mode") {
      yield* deps.helperMode(address, item.act.mode);
      return;
    }
    // Disposable side questions stay read-only and on the engine whose cache their fork reads;
    // a helper stays on its engine, and plans nothing.
    if (
      item.kind === "act" &&
      (item.act.op === "set-mode" || item.act.op === "plan" || item.act.op === "implement")
    )
      return yield* Effect.fail(
        address.kind === "side" ? new SideReadOnly({}) : new HelperFixed({}),
      );
    if (item.kind === "window" && item.request.op === "switch-engine")
      return yield* Effect.fail(
        address.kind === "side" ? new SideEngineFixed({}) : new HelperFixed({}),
      );
    const open = yield* hold(address);
    if (item.kind === "window") {
      yield* windowRequest(item.request, open);
      return;
    }
    return yield* deliver(yield* open.conversation.chosen(), item);
  });
  /** A helper settled with its engine open rests after `restMs`; any news
   * before then is work, which starts the wait again. */
  const rest = Effect.fn("OwnConversations.rest")(function* (open: Held, settled: boolean) {
    yield* FiberHandle.clear(open.resting);
    const session = open.conversation.session;
    if (!session || !settled || (yield* session.view).connection.state !== "ready") return;
    yield* FiberHandle.run(
      open.resting,
      Effect.sleep(deps.restMs).pipe(
        Effect.andThen(() => session.rest()),
        Effect.catchCause((cause) => Effect.logWarning("Resting a helper failed", cause)),
      ),
    );
  });
  const close = Effect.fn("OwnConversations.close")(function* (
    open: Held,
    reason: string,
    cutOff?: CutOffKind,
  ) {
    yield* FiberHandle.clear(open.resting);
    yield* open.feed.close(reason);
    yield* open.conversation
      .close(reason, cutOff)
      .pipe(
        Effect.ensuring(
          open.feed.flush().pipe(Effect.orDie, Effect.ensuring(Scope.close(open.scope, Exit.void))),
        ),
      );
  });
  /** Gone before waiting for the engine: a side question's address holds
   * nothing again; a helper's opens again when something reaches it. */
  const release = Effect.fn("OwnConversations.release")(function* (
    address: OwnConversation,
    reason: string,
    cutOff = false,
  ) {
    const key = targetKey(address);
    if (address.kind === "side") yield* Ref.update(gone, (all) => new Set([...all, key]));
    const pending = (yield* Ref.get(held)).get(key);
    yield* Ref.update(held, (all) => {
      const next = new Map(all);
      next.delete(key);
      return next;
    });
    addresses.delete(key);
    if (pending) {
      const result = yield* Deferred.await(pending).pipe(Effect.result);
      if (result._tag === "Success") yield* close(result.success, reason, cutOff);
    }
  });
  /** A parent closes: its helpers close first, a turn of theirs cut off as
   * its own is (`cutOff`, Matter's quit), their files kept. */
  const closeHelpersOf = Effect.fn("OwnConversations.closeHelpersOf")(function* (
    parent: HelperTree,
    reason: string,
    cutOff?: CutOffKind,
  ) {
    const helpers = [...(yield* Ref.get(held)).keys()].flatMap((key) => {
      const address = addresses.get(key);
      return address?.kind === "helper" && sameTree(address.parent, parent) ? [address] : [];
    });
    yield* Effect.forEach(helpers, (address) => release(address, reason, cutOff), {
      concurrency: 8,
      discard: true,
    });
    return helpers;
  });
  const closeSide = Effect.fn("OwnConversations.closeSide")(function* (
    address: Extract<OwnConversation, { kind: "side" }>,
  ) {
    yield* release(address, "The side question closed");
    yield* Ref.update(folders, (all) => {
      const next = new Map(all);
      next.delete(address.side);
      return next;
    });
    yield* removeSide(deps.home, address.side);
  });
  const each = Effect.fn("OwnConversations.each")(function* (
    act: (session: EngineSession) => Effect.Effect<void, ConversationError>,
  ) {
    for (const pending of (yield* Ref.get(held)).values()) {
      const result = yield* Deferred.await(pending).pipe(Effect.result);
      const session = result._tag === "Success" ? result.success.conversation.session : undefined;
      if (session) yield* act(session);
    }
  });
  const closeAll = Effect.fn("OwnConversations.closeAll")(function* (
    reason: string,
    cutOff: CutOffKind = "clean",
  ) {
    const all = yield* Ref.getAndSet(
      held,
      new Map<string, Deferred.Deferred<Held, ConversationError>>(),
    );
    yield* Ref.update(gone, (before) => new Set([...before, ...all.keys()]));
    yield* Effect.forEach(
      [...all],
      ([key, pending]) =>
        Deferred.await(pending).pipe(
          // A helper's turn is cut off by the quit/update, and carries on as it opens again.
          Effect.flatMap((open: Held) =>
            close(open, reason, addresses.get(key)?.kind === "helper" ? cutOff : undefined),
          ),
          Effect.catchCause((cause) => Effect.logWarning("Closing a side question failed", cause)),
        ),
      { concurrency: 8, discard: true },
    );
  });
  return {
    start,
    side,
    hold,
    sessionOf,
    snapshot,
    deliver: deliverTo,
    closeSide,
    closeHelpersOf,
    each,
    closeAll,
  };
});

export type OwnConversations = Effect.Success<ReturnType<typeof makeOwnConversations>>;

/** Its state as its window reads it, as Matter's agent's is. */
const stateOf = Effect.fn("OwnConversations.state")(function* ({ conversation }: Held) {
  const session = conversation.session;
  if (!session) return yield* Effect.die(new Error("A side question has no session"));
  const current = yield* session.view;
  const view = sessionShown(current, conversation.selection.switching) ?? current;
  const entries = yield* session.transcript();
  const choice = conversation.selection.choice;
  return {
    view: structuredClone(view),
    settled: settledOf(current, entries),
    answered: answeredOf(current, entries),
    ...(choice ? { engineChoice: structuredClone(choice) } : {}),
  };
});
