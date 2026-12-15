import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { toast } from "sonner";
import {
  type Adds,
  type Behind,
  type ComputersView,
  deviceNameOf,
  type ReachedComputer,
  type Standing,
  standingOfFailure,
  UPDATING_MS,
  type UpdateOutcome,
} from "../../contract/computers.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { isIpcFailure } from "../../sdk/ipc-failure.ts";
import type { Reaches } from "../bridges.ts";
import { type Connection, connectionOf, connections } from "../connections.ts";
import { pageLife, reach, waitsForThePerson } from "../reach.ts";
import { pushed, started } from "./main.ts";
import { connectionsAtom, deviceAtom, deviceOfPage } from "./registry.tsx";

const NONE: ComputersView = { ok: true, computers: [] };

/** The other computers this device reaches, its roster (`Device.computers`):
 * in Matter's window, as its own server keeps them (a page on another device
 * reads a refusal). */
export const computersAtom = pushed<ComputersView>((get) => {
  const { computers } = deviceOfPage(get);
  // A browser a computer serves reaches no other.
  if (computers.kind === "none") return { snapshot: async () => NONE, subscribe: () => () => {} };
  return { snapshot: () => computers.snapshot(), subscribe: (heard) => computers.onChange(heard) };
});

/** An agent's ask that the person add a computer, by its ID: Settings →
 * Connections shows Add a computer for it, saying so. `live` turns false once
 * the ask ended unanswered (its call cancelled): the sheet then closes while
 * nothing is typed in it. Only Matter's window is asked. */
export interface AddAsked {
  readonly ask: string;
  readonly live: boolean;
}
export const addAskedAtom = Atom.keepAlive(Atom.make<AddAsked | undefined>(undefined));

/** The computers whose Remove is under way, from the press until it is over,
 * for the page's life: their rows say so and offer nothing, whoever looks,
 * the page left and come back to included. */
export const removingAtom = Atom.keepAlive(Atom.make<Readonly<Record<string, true>>>({}));

/** Remove's last words (or failure), kept for the device so Settings drawing
 * its pages anew when the removed computer was the one it was at doesn't lose
 * them; cleared by the next act on Settings → Connections. */
export const removedNoticeAtom = Atom.keepAlive(Atom.make<Problem | undefined>(undefined));

/** How many Settings → Connections views are on screen right now (`shown`
 * true): survives `SettingsPages` remounting when the computer Settings is at
 * changes, and drops to 0 when Connections is left or Settings closes. */
export const connectionsOnScreenAtom = Atom.keepAlive(Atom.make(0));

/** Delivers what Remove ended with: on Settings → Connections while it is on
 * screen, else once as a toast without keeping it for the next visit. */
export function sayRemoved(
  registry: AtomRegistry.AtomRegistry,
  notice: Problem,
  kind: "notice" | "error" = "notice",
): void {
  if (registry.get(connectionsOnScreenAtom) > 0) {
    registry.set(removedNoticeAtom, notice);
  } else if (kind === "error") {
    toast.error(problemLine(notice));
  } else {
    toast(problemLine(notice));
  }
}

/** Whether the device has a network now: a computer's window always has. */
export const onlineAtom = started((get) => {
  const { network } = deviceOfPage(get);
  return { snapshot: network.online(), subscribe: network.onChange };
});

/** How this device adds a computer, which the words for one away say:
 * a phone's app pairs, Matter's window adds by link. */
export const addsAtom = Atom.make(
  (get): Adds => (get(deviceAtom)?.computers.kind === "pairing" ? "pairing" : "link"),
);

/** The computers added here, none while they can't be read. */
export const addedAtom = Atom.map(computersAtom, (said): readonly ReachedComputer[] =>
  AsyncResult.isSuccess(said) && said.value.ok ? said.value.computers : [],
);

/** Keeps the page's own connection's computer as its server says it is:
 * renamed, every row, menu and line of this page names it so at once. Its
 * name is that connection's fact, heard over it; a page with no computer of
 * its own hears none. The own connection is the page's for its life, read
 * once: the renames this writes don't make it listen again. */
export const ownNameAtom = Atom.make((get) => {
  const { registry } = get;
  const own = registry.get(connectionsAtom).here;
  if (!own) return;
  get.addFinalizer(
    own.matter.onComputer((computer) =>
      registry.update(connectionsAtom, (held) =>
        held.here && held.here.computer.id === computer.id
          ? connections(
              { ...held.here, computer },
              held.all.filter((each) => each !== held.here),
            )
          : held,
      ),
    ),
  );
});

/** Why a request of a computer the page holds no connection to isn't made,
 * in the words its windows say it in: by its name on the device's roster,
 * read as the request is refused, else plainly. */
export const unreached = (registry: AtomRegistry.AtomRegistry, computer: string): Problem => {
  const name = registry.get(addedAtom).find((each) => each.id === computer)?.name;
  return { message: name ? `${name} isn't reachable.` : "That computer isn't reachable." };
};

/** A press of a computer's Update, held until `UPDATING_MS` after it: the
 * releases it asked from and to, and where it stands: asked, and not
 * answered yet or not by its bound; accepted, that computer restarting; or
 * refused by that computer, on its release `version`, for `why`. `mark` is
 * this one press, whose bound ends it and no later one. */
export interface Pressed {
  readonly from: string;
  readonly to: string;
  readonly stands:
    | { readonly kind: "asked" | "accepted" }
    | Extract<UpdateOutcome, { readonly kind: "refused" }>;
  readonly mark: symbol;
}

/** What the page holds of a computer added here, beside its roster entry
 * and its connection: where its reach stands (none before its reach
 * starts), which side is older as read while it stood outdated, a press of
 * its Update until its bound, and, while its reach runs, whether a try is
 * under way, whether the person asked for it (a Try now, wherever pressed),
 * and how to try now. Facts, untimed: when a try is said is the drawing
 * place's (`useTrying`). */
export interface ComputerFacts {
  readonly reach?: Standing;
  readonly behind?: Behind;
  /** On a phone, its app is getting the page this computer offers now
   * (`pageRefreshAtom`), or has looked: `beside` another computer on the
   * page's own release, where one is connected. */
  readonly page?: { readonly getting: true } | { readonly beside?: string };
  readonly pressed?: Pressed;
  readonly trying?: boolean;
  readonly asked?: boolean;
  readonly tryNow?: () => void;
}

/** Each computer's facts, by its ID: the one place the page keeps them. */
export const factsAtom = Atom.keepAlive(Atom.make<Readonly<Record<string, ComputerFacts>>>({}));

/** Changes computer `id`'s facts as `change` says, the others' as they were. */
const changeFacts = (
  registry: AtomRegistry.AtomRegistry,
  id: string,
  change: (was: ComputerFacts) => ComputerFacts,
) => registry.update(factsAtom, (all) => ({ ...all, [id]: change(all[id] ?? {}) }));

/** A computer on the page, one record: its roster entry, what the page
 * holds of it, and its connection while the page holds one. Every place
 * that says where it stands reads it through one presentation (`present`). */
export interface ComputerRecord extends ComputerFacts {
  readonly computer: ReachedComputer;
  readonly connection?: Connection;
}

/** Every computer added here, in the roster's order, each one record.
 * Live name and icon heard on the connection override stale roster fields. */
export const recordsAtom = Atom.make((get): readonly ComputerRecord[] => {
  const facts = get(factsAtom);
  const held = get(connectionsAtom);
  const added = get(addedAtom);
  return added.map((computer) => {
    const fact = facts[computer.id];
    const connection = connectionOf(held, computer.id);
    const live = connection
      ? {
          ...computer,
          name: connection.computer.name,
          ...(connection.computer.icon ? { icon: connection.computer.icon } : {}),
        }
      : computer;
    const page =
      fact?.reach?.kind === "outdated" && fact.page !== undefined
        ? "getting" in fact.page
          ? fact.page
          : (() => {
              const peer = added.find(
                (each) => each.id !== computer.id && facts[each.id]?.reach?.kind === "connected",
              );
              const beside = peer && (connectionOf(held, peer.id)?.computer.name ?? peer.name);
              return beside ? { beside } : {};
            })()
        : undefined;
    return { ...fact, page, computer: live, ...(connection ? { connection } : {}) };
  });
});

/** What the roster of Matter's window asks for an update: the rest is a phone's. */
type Updates = Pick<Extract<Reaches, { kind: "link" }>, "behind" | "update">;

/**
 * Presses computer `id`'s Update, from release `from` to `to`, as its row
 * showed them: its row says "Updating…" at once and for `UPDATING_MS` at
 * most, the old answer of which side is older is dropped, and once that
 * computer says it restarts, its reach tries now, so it connects again
 * as soon as it is back. A refusal stays on its row until the bound; a
 * release that changed meanwhile is read again. A failure to ask is thrown
 * for the page to say, with the row as it was.
 */
export async function pressUpdate(
  registry: AtomRegistry.AtomRegistry,
  computers: Updates,
  id: string,
  from: string,
  to: string,
): Promise<void> {
  const press: Pressed = { from, to, stands: { kind: "asked" }, mark: Symbol(id) };
  const mine = () => registry.get(factsAtom)[id]?.pressed?.mark === press.mark;
  const drop = () => {
    if (mine()) changeFacts(registry, id, ({ pressed: _pressed, ...facts }) => facts);
  };
  changeFacts(registry, id, ({ behind: _was, ...facts }) => ({ ...facts, pressed: press }));
  setTimeout(drop, UPDATING_MS);
  let outcome: UpdateOutcome;
  try {
    outcome = await computers.update(id, from, to);
  } catch (cause) {
    drop();
    throw cause;
  }
  if (!mine()) return;
  const stands = (now: Pressed["stands"]) =>
    changeFacts(registry, id, (facts) => ({ ...facts, pressed: { ...press, stands: now } }));
  // No answer by its bound: still asked, its row says so until the bound.
  if (outcome.kind === "unanswered") return;
  if (outcome.kind === "restarting") {
    stands({ kind: "accepted" });
    // Tried now, so it connects again as soon as it is back.
    return registry.get(factsAtom)[id]?.tryNow?.();
  }
  if (outcome.kind === "refused") return stands(outcome);
  drop();
  keepBehind(
    registry,
    id,
    await computers.behind(id).catch((cause: unknown) => void behindFailed(registry, id, cause)),
  );
}

/** Which side of computer `id` is older as read again at a press: kept, or
 * dropped once both run the same Matter. */
export const behindNow = (registry: AtomRegistry.AtomRegistry, id: string, behind: Behind | null) =>
  changeFacts(registry, id, ({ behind: _was, ...facts }) =>
    behind ? { ...facts, behind } : facts,
  );

/** Stops a running reacher by registry and computer ID when an out-of-band check
 * (such as `behindFailed`) learns that the pairing was refused. */
const reacherStoppers = new WeakMap<AtomRegistry.AtomRegistry, Map<string, () => void>>();

/**
 * A read of which side of computer `id` is older that failed with `cause`:
 * nothing of the read before stays, so no Update is offered from it, and
 * that computer's own word that it no longer lets this one in is its row's
 * standing, and nothing of its connection stays on screen, one kept away
 * included. Answers whether it was that word.
 */
export const behindFailed = (
  registry: AtomRegistry.AtomRegistry,
  id: string,
  cause: unknown,
): boolean => {
  const standing = standingOfFailure(isIpcFailure(cause) ? cause.code : undefined);
  const refused = standing.kind === "unpaired" || standing.kind === "another";
  changeFacts(registry, id, ({ behind: _was, ...facts }) =>
    refused ? { ...facts, reach: standing, trying: false, asked: false } : facts,
  );
  if (refused) {
    reacherStoppers.get(registry)?.get(id)?.();
    registry.update(connectionsAtom, ({ here, all }) =>
      connections(
        here,
        all.filter((each) => each !== here && each.computer.id !== id),
      ),
    );
  }
  return refused;
};

/** Which side of computer `id` is older, kept only while it still stands outdated. */
const keepBehind = (
  registry: AtomRegistry.AtomRegistry,
  id: string,
  behind: Behind | null | undefined,
) => {
  if (behind && registry.get(factsAtom)[id]?.reach?.kind === "outdated")
    changeFacts(registry, id, (facts) => ({ ...facts, behind }));
};

/**
 * Keeps this computer's device on each computer it reaches named for it
 * (`deviceNameOf`), so that computer's Remote access, cards and log say the
 * name the person gave this one: once over each connection as it is up,
 * and again as the person renames this computer. Matter's window alone: a
 * phone's device is the phone. A rename refused there leaves the name it
 * had, asked again as the page's connections next change. Answers how to stop.
 */
const nameThere = (registry: AtomRegistry.AtomRegistry) => {
  /** The name each connection's device there was given, by its bridge. */
  const given = new WeakMap<Connection["matter"], string>();
  return registry.subscribe(
    connectionsAtom,
    ({ here, all }) => {
      if (!here) return;
      const name = deviceNameOf(here.computer.name);
      for (const { matter, state } of all) {
        const device = matter.devices.here;
        if (matter === here.matter || state.kind !== "live" || device === null) continue;
        if (given.get(matter) === name) continue;
        given.set(matter, name);
        void matter.devices.rename(device, name).catch(() => given.delete(matter));
      }
    },
    { immediate: true },
  );
};

/**
 * Keeps a connection to each computer on the device's roster, mounted for
 * the page's life in Matter's window: one starts as a computer is added, stops as it
 * is removed, and each stands and comes back on its own, so one asleep holds
 * up no other and not the page; one that ended this one's way in starts
 * again once its row changes, as when it is paired again. Its connections join the page's own
 * (`connectionsAtom`), and leave it as they close.
 */
export const reachersAtom = Atom.make((get) => {
  const { registry } = get;
  const device = deviceOfPage(get);
  const { computers } = device;
  if (computers.kind === "none") return;
  const reaching = { ...device, computers };
  const running = new Map<string, ReturnType<typeof reach>>();
  const stoppers = new Map<string, () => void>();
  reacherStoppers.set(registry, stoppers);
  const stopReacher = (id: string) => {
    running.get(id)?.stop();
    running.delete(id);
    stoppers.delete(id);
  };
  let previousRoster = new Map<string, ReachedComputer>();
  let previousHelpers: string | undefined;
  const sameComputer = (a: ReachedComputer | undefined, b: ReachedComputer) =>
    a !== undefined &&
    a.id === b.id &&
    a.name === b.name &&
    a.origin === b.origin &&
    a.icon === b.icon &&
    a.off === b.off;
  /** Joins `computer`'s connection to the page's, or takes it out: the
   * others' in the roster's order, the one place it is kept, so a computer
   * coming back, renamed or away never moves (`connectionsAtom`). */
  const held = (computer: string, connection: Connection | null) =>
    registry.update(connectionsAtom, ({ here, all }) => {
      const order = registry.get(addedAtom).map(({ id }) => id);
      const rank = (each: Connection) => order.indexOf(each.computer.id);
      return connections(
        here,
        [
          ...all.filter((each) => each !== here && each.computer.id !== computer),
          ...(connection ? [connection] : []),
        ].sort((a, b) => rank(a) - rank(b)),
      );
    });
  /** Which side of `computer` is older, read as its row stands outdated
   * and kept only while it still does: none for a phone's roster. */
  const readBehind = (computer: string) => {
    if (computers.kind !== "link") return;
    void computers.behind(computer).then(
      (behind) => keepBehind(registry, computer, behind),
      // Not read: its row says it needs an update, without which side, or
      // that it no longer lets this one in, on its own word.
      (cause: unknown) => void behindFailed(registry, computer, cause),
    );
  };
  const standing = (computer: string, reach: Standing) => {
    changeFacts(registry, computer, ({ behind, ...facts }) => ({
      ...facts,
      reach,
      ...(reach.kind === "outdated" && behind ? { behind } : {}),
    }));
    if (reach.kind === "outdated") readBehind(computer);
  };
  /** Whether a try of `computer` is under way: one ending is no longer asked. */
  const tried = (computer: string, trying: boolean) =>
    changeFacts(registry, computer, (facts) => ({
      ...facts,
      trying,
      ...(trying ? {} : { asked: false }),
    }));
  /** Forgets all the page held of `computer`: removed, or off here. */
  const forget = (computer: string) =>
    registry.update(factsAtom, ({ [computer]: _was, ...others }) => others);
  const follow = (said: AsyncResult.AsyncResult<ComputersView, unknown>) => {
    const view = AsyncResult.isSuccess(said) && said.value.ok ? said.value : undefined;
    const roster = view ? view.computers : [];
    const helpersKey = view?.helpers ? JSON.stringify(view.helpers) : undefined;
    const helpersChanged = helpersKey !== previousHelpers;
    // One turned off here is asked nothing: its reach stops, as a removed one's.
    const added = roster.filter((computer) => !computer.off);
    const rosterIds = new Set(roster.map((c) => c.id));
    const someRemoved = [...previousRoster.keys()].some((id) => !rosterIds.has(id));
    const changedIds = new Set(
      roster.filter((c) => !sameComputer(previousRoster.get(c.id), c)).map((c) => c.id),
    );
    const someOtherChanged = someRemoved || changedIds.size > 0;
    for (const [id] of running)
      if (!added.some((computer) => computer.id === id)) {
        stopReacher(id);
        held(id, null);
        forget(id);
      }
    // One that waits for the person stopped (ended this one's way in, another
    // computer at its address, no Matter there); restart it only when its own
    // entry changed, or on an explicit re-pair push (neither helpers nor another
    // computer changed). Never restart it because helpers or another peer changed.
    for (const computer of added)
      if (waitsForThePerson(registry.get(factsAtom)[computer.id]?.reach)) {
        const ownChanged = changedIds.has(computer.id);
        const explicitRepairPush =
          !helpersChanged && !someOtherChanged && previousRoster.has(computer.id);
        if (ownChanged || explicitRepairPush) stopReacher(computer.id);
      }
    previousRoster = new Map(roster.map((c) => [c.id, c]));
    previousHelpers = helpersKey;
    // On a phone, the native bridge (`device.network`) is the single authoritative
    // source of network events (offline, online, and link handovers), avoiding
    // duplicate wakes alongside `window`'s `online` event.
    const life =
      computers.kind === "pairing" ? { ...pageLife, onNetwork: () => () => {} } : pageLife;
    for (const computer of added)
      if (!running.has(computer.id)) {
        const reacher = reach(
          computer,
          reaching,
          __MATTER_BUILD__,
          {
            state: (state) => standing(computer.id, state),
            connection: (connection) => held(computer.id, connection),
            trying: (trying) => tried(computer.id, trying),
          },
          life,
        );
        running.set(computer.id, reacher);
        // Stop the reacher in place without removing it from `running`, so
        // `follow()` only recreates it when the computer's own entry changes
        // or on an explicit re-pair push (never on unrelated helper/peer updates).
        stoppers.set(computer.id, () => {
          running.get(computer.id)?.stop();
        });
        // The person's Try now: a try under way, or the one it starts, is
        // asked for; a press that started none (the reach wasn't waiting and
        // none ran) leaves none asked.
        const tryNow = () => {
          changeFacts(registry, computer.id, (facts) => ({ ...facts, asked: true }));
          reacher.tryNow();
          if (!registry.get(factsAtom)[computer.id]?.trying)
            changeFacts(registry, computer.id, (facts) => ({ ...facts, asked: false }));
        };
        changeFacts(registry, computer.id, (facts) => ({ ...facts, tryNow }));
      }
  };
  get.addFinalizer(registry.subscribe(computersAtom, follow, { immediate: true }));
  if (computers.kind === "link") get.addFinalizer(nameThere(registry));
  // The device's network going off retires live sockets immediately so messages
  // queue cleanly instead of hanging on dead sockets; coming back while the page
  // shows wakes every computer under its `NETWORK_TRY_GAP_MS` floor.
  get.addFinalizer(
    device.network.onChange((online) => {
      if (!online) {
        for (const reacher of running.values()) reacher.networkOffline();
        return;
      }
      if (document.visibilityState !== "visible") return;
      for (const reacher of running.values()) reacher.networkWake();
    }),
  );
  // As the page's registry goes: its atoms go with it, and a stopped reach's
  // Try now does nothing.
  get.addFinalizer(() => {
    for (const reacher of running.values()) reacher.stop();
    running.clear();
    stoppers.clear();
    reacherStoppers.delete(registry);
  });
});
