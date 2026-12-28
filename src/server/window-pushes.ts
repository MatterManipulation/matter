import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { encodeValue } from "../contract/codec.ts";
import { identityOf } from "../contract/quark-identity.ts";
import { Connections } from "../door/connections.ts";
import { Devices } from "../door/devices.ts";
import { AppServers } from "../home/app-servers.ts";
import { ThisComputer } from "../home/computer.ts";
import { Onboarding } from "../home/onboarding.ts";
import { Permissions } from "../home/permissions.ts";
import { Person } from "../home/person.ts";
import { AgentPreferences, ViewPreferences } from "../home/preferences.ts";
import { Marketplaces } from "../installer/marketplaces.ts";
import { QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { Updates } from "../updates/updates.ts";
import { Agent } from "./agent.ts";
import { Attention, QuietTurns } from "./attention.ts";
import { Computers } from "./computers.ts";
import { Confirmations } from "./confirmations.ts";
import { Dictation } from "./dictation.ts";
import { FoundComputers } from "./found-computers.ts";
import { AppDocuments } from "./mcp-apps.ts";
import { Palettes } from "./palette.ts";
import { QuarkChanges } from "./quark-changes.ts";
import { QuarkNotices } from "./quark-notifications.ts";
import { Scheduler } from "./scheduler.ts";
import { SkillsSync } from "./skills-sync.ts";
import { Looks } from "./themes.ts";
import { wireMatterState } from "./wire-state.ts";

/** Each change after the first, which the window reads with its snapshot. */
const later = <A>(ref: SubscriptionRef.SubscriptionRef<A>) =>
  Stream.drop(SubscriptionRef.changes(ref), 1);

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A 32-byte SHA-256 fingerprint of `value`'s CBOR wire bytes, or `undefined`
 * if encoding fails (never throws, so a bad emission cannot kill a push fiber). */
const wireDigest = (channel: string, value: unknown): Effect.Effect<Buffer | undefined> =>
  Effect.try({
    try: () => createHash("sha256").update(encodeValue(value)).digest(),
    catch: errorText,
  }).pipe(
    Effect.catch((message) =>
      Effect.as(Effect.logWarning(`Skipped wire digest on ${channel}: ${message}`), undefined),
    ),
  );

/** Sends one push, containing any transport/encoding error so the subscriber
 * fiber stays alive for later valid updates. Returns whether the push ran. */
const tryTell = <A>(channel: string, tell: (value: A) => void, value: A): Effect.Effect<boolean> =>
  Effect.try({
    try: () => {
      tell(value);
      return true;
    },
    catch: errorText,
  }).pipe(
    Effect.catch((message) =>
      Effect.as(Effect.logWarning(`Push on ${channel} failed: ${message}`), false),
    ),
  );

/**
 * Everyone's state, told to every connection for as long as Matter runs: for
 * each fact (a `SubscriptionRef` or a stream), a fiber in this layer's scope
 * that pushes its changes; for each heard (`Listeners`), a registration. What
 * is one connection's (a service's frames, its gluons' changes) its owner
 * pushes to that connection. A grant reaches the quarks' processes before its
 * change returns, and the Dock counts nothing at quit.
 */
export const windowPushesLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const { everyone: push } = yield* Connections;
    const states = yield* QuarkStates;
    const agent = yield* Agent;
    const notice = yield* Attention;
    const going = yield* QuietTurns;
    const notices = yield* QuarkNotices;
    const palettes = yield* Palettes;
    const confirmations = yield* Confirmations;
    const run = yield* FiberSet.makeRuntime<never>();
    /** Pushes each value of `stream` on `channel`. */
    const pushed = <A>(stream: Stream.Stream<A>, tell: (value: A) => void) =>
      Stream.runForEach(stream, (value) => Effect.sync(() => tell(value))).pipe(Effect.forkScoped);
    /** Pushes each value of `stream` whose 32-byte wire digest differs from
     * the last successfully broadcast value. */
    const pushedDistinct = <A>(
      channel: string,
      stream: Stream.Stream<A>,
      tell: (value: A) => void,
    ) => {
      let last: Buffer | undefined;
      return Stream.runForEach(stream, (value) =>
        Effect.gen(function* () {
          const next = yield* wireDigest(channel, value);
          if (next === undefined) {
            last = undefined;
            return;
          }
          if (last?.equals(next)) return;
          last = (yield* tryTell(channel, tell, value)) ? next : undefined;
        }),
      ).pipe(Effect.forkScoped);
    };
    /** Pushes each change of `ref` after its initial value, skipping no-op
     * updates whose 32-byte wire digest matches what was last broadcast. */
    const pushedChanges = <A>(
      channel: string,
      ref: SubscriptionRef.SubscriptionRef<A>,
      tell: (value: A) => void,
    ) => {
      let seeded = false;
      let last: Buffer | undefined;
      return Stream.runForEach(SubscriptionRef.changes(ref), (value) =>
        Effect.gen(function* () {
          const next = yield* wireDigest(channel, value);
          if (!seeded) {
            seeded = true;
            last = next;
            return;
          }
          if (next === undefined) {
            last = undefined;
            return;
          }
          if (last?.equals(next)) return;
          last = (yield* tryTell(channel, tell, value)) ? next : undefined;
        }),
      ).pipe(Effect.forkScoped);
    };

    yield* pushedChanges("matterAgent.schedules.subscribe", (yield* Scheduler).published, (book) =>
      push("matterAgent.schedules.subscribe", book),
    );
    // `agent.waiting` and `agent.activity` are already deduplicated at source (`kept.ts`).
    yield* pushed(later(agent.waiting), (waiting) =>
      push("matterAgent.quarkAgents.subscribe", waiting),
    );
    yield* pushed(later(agent.activity), (activity) =>
      push("matterAgent.quarkActivity.subscribe", activity),
    );
    yield* pushed((yield* Dictation).views, (view) => push("matter.dictation.subscribe", view));
    yield* pushedDistinct(
      "matter.marketplaces.subscribe",
      (yield* Marketplaces).changes,
      (snapshot) => push("matter.marketplaces.subscribe", snapshot),
    );
    yield* pushed((yield* Updates).views, (view) => push("matter.updates.subscribe", view));
    yield* pushed(Stream.drop(notices.views, 1), (view) =>
      push("matter.notifications.subscribe", view),
    );
    yield* pushedChanges("matter.quarks.subscribe", (yield* QuarkChanges).snapshot, (quarks) =>
      push("matter.quarks.subscribe", quarks),
    );
    // What waits for the person shows in every connection and draws them, as each card comes and goes.
    yield* Stream.runForEach(confirmations.changes, (requests) =>
      Effect.andThen(
        Effect.sync(() => push("matter.confirmations.subscribe", [...requests])),
        notice.confirmations(requests),
      ),
    ).pipe(Effect.forkScoped);
    // Matter's state: the window's (trimmed to wire fields, deduplicated),
    // the palette's quarks, and what notices keep only for quarks still installed.
    let seededState = false;
    let lastState: Buffer | undefined;
    yield* Stream.runForEach(SubscriptionRef.changes(states.state), (state) =>
      Effect.gen(function* () {
        const wired = wireMatterState(state);
        const next = yield* wireDigest("matter.subscribe", wired);
        if (!seededState) {
          seededState = true;
          lastState = next;
          return;
        }
        if (next === undefined) {
          lastState = undefined;
        } else if (!lastState?.equals(next)) {
          lastState = (yield* tryTell(
            "matter.subscribe",
            (value) => push("matter.subscribe", value),
            wired,
          ))
            ? next
            : undefined;
        }
        const installed = yield* Ref.get(states.installed);
        const has = (installation: string) =>
          installed.some((quark) => quark.installation === installation);
        yield* palettes.follow(installed.map(identityOf));
        run(notice.removed(has));
        run(going.keep((source) => source === "matter" || has(source)));
      }),
    ).pipe(Effect.forkScoped);

    // A grant reaches the quarks' processes before its change returns; the
    // window hears the servers allowed once the change is on disk.
    yield* (yield* Permissions).heard((grants) => run(states.setPermissions(grants)));
    yield* (yield* AppServers).heard((allowed) => push("matterAgent.apps.onAllowed", [...allowed]));
    yield* (yield* Looks).heard((snapshot) => push("matter.appearance.onChange", snapshot));
    yield* (yield* Onboarding).heard((progress) => push("matter.onboarding.onChange", progress));
    yield* (yield* Person).heard((person) => push("matter.person.onChange", person));
    yield* (yield* ThisComputer).heard((computer) => push("matter.onComputer", computer));
    yield* (yield* SkillsSync).heard((view) => push("matter.skills.onSync", view));
    const devices = yield* Devices;
    yield* devices.heard((view) => push("matter.devices.onChange", view));
    yield* devices.paired(({ name }) => push("matter.devices.onPaired", name));
    yield* devices.linkSpent(() => push("matter.devices.onLinkSpent"));
    yield* devices.kept((left) => push("matter.devices.onLink", left ?? null));
    yield* devices.turned((reach) => push("matter.devices.onTurned", reach));
    // Only Matter's window holds the sessions this computer keeps on others.
    const { window } = yield* Connections;
    yield* (yield* Computers).heard(
      (view) => void window()?.push("matter.computers.onChange", view),
    );
    yield* (yield* FoundComputers).heard(
      (view) => void window()?.push("matter.computers.onFound", view),
    );
    yield* (yield* ViewPreferences).heard((snapshot) =>
      push("matter.viewPreferences.onChange", snapshot),
    );
    yield* (yield* AgentPreferences).heard((snapshot) =>
      push("matter.agentPreferences.onChange", snapshot),
    );
    yield* palettes.changed((change) => push("matter.palette.subscribe", change));
    yield* (yield* QuarkLogs).lines(({ quarkId, line }) =>
      push("matter.quarkLogs.subscribe", quarkId, line),
    );
    // An app's frame closed, or the connection that held it: its
    // conversation refuses its call still waiting on a card. One whose
    // conversation isn't open has no card to withdraw.
    yield* (yield* AppDocuments).closed(({ token, owner }) =>
      run(
        Effect.ignore(
          agent.toConversation(owner, { kind: "app", request: { op: "close", document: token } }),
        ),
      ),
    );
    // At quit the Dock counts nothing, and what was posted is closed.
    yield* Effect.addFinalizer(() =>
      Effect.all([notice.confirmations([]), notice.agent(null), notice.looked], { discard: true }),
    );
  }),
);
