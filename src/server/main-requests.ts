import { join } from "node:path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { ENGINE_CHOICES } from "../agent/engines.ts";
import { SubagentNoConversation } from "../agent/subagent-failures.ts";
import { failedWith, subagentResultSchema } from "../agent/subagents.ts";
import type { EngineView } from "../agent/view.ts";
import { Connections } from "../door/connections.ts";
import { Devices } from "../door/devices.ts";
import { ThisComputer } from "../home/computer.ts";
import { workshopOf } from "../home/conversation-files.ts";
import { Home } from "../home/home.ts";
import { Permissions } from "../home/permissions.ts";
import { Person } from "../home/person.ts";
import { ViewPreferences } from "../home/preferences.ts";
import { InstalledQuarks } from "../home/registry.ts";
import { Installer } from "../installer/installer.ts";
import { Marketplaces } from "../installer/marketplaces.ts";
import { InstallProgress, statusView, updateIn } from "../installer/status.ts";
import { type KnownEngine, MainRequests } from "../quark-host/ports.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import type { Scripts } from "../quark-host/scripts.ts";
import { agentEngineOptionsSchema } from "../sdk/agent-state.ts";
import { resolveTheme } from "../sdk/appearance.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import { paletteTheme } from "../sdk/pages.ts";
import { personLine } from "../sdk/person.ts";
import { Updates } from "../updates/updates.ts";
import { Agent } from "./agent.ts";
import { agentAppearance } from "./agent-appearance.ts";
import { agentComputers } from "./agent-computers.ts";
import { agentInstalls } from "./agent-installs.ts";
import { agentMarketplaces } from "./agent-marketplaces.ts";
import { agentQuarkRestart, agentQuarkSwitch, startQuarkAgain } from "./agent-quarks.ts";
import { agentRemoteAccess } from "./agent-remote-access.ts";
import { agentRemovals } from "./agent-removals.ts";
import { agentSchedules } from "./agent-schedules.ts";
import { AgentSecrets } from "./agent-secrets.ts";
import { linkedRequestOf } from "./computer-agents.ts";
import { Computers } from "./computers.ts";
import { Confirmations } from "./confirmations.ts";
import { WebDesk } from "./desks.ts";
import { onACard } from "./devices-handlers.ts";
import { Kit } from "./kit.ts";
import { AgentUnavailable } from "./quark-agents.ts";
import { QuarkChanges } from "./quark-changes.ts";
import { QuarkSet } from "./quarks.ts";
import type { Scheduler, SchedulerPorts } from "./scheduler.ts";
import { Looks } from "./themes.ts";

/** How an engine stands for an agent naming it, from what Matter last heard. */
const engineState = (view: EngineView | undefined): KnownEngine["state"] =>
  view?.install.state !== "installed"
    ? "not installed"
    : view.identity?.signedIn === false
      ? "signed out"
      : "ready";

/**
 * What Matter's own tools ask of main (`MainRequests`): its installs,
 * removals and marketplaces, a quark's secret and a conversation's
 * schedules from the person, through main's one queue of cards; whether
 * devices reach Matter, and opening it to them on the person's card; the
 * computers this one reaches, its name, and removing one on their card; its
 * look, changed at once while the person allows it; quarks'
 * sources and what the update check found; its pages; and what the endpoint
 * tells. `locale` is the system's, read once as the server starts, which a
 * schedule's clock reads; `version`
 * is the running Matter's, which its endpoint names itself by.
 */
export const mainRequestsLayer = (locale: string, version: string) =>
  Layer.effect(
    MainRequests,
    Effect.gen(function* () {
      const { path: home } = yield* Home;
      const installer = yield* Installer;
      const changes = yield* QuarkChanges;
      const set = yield* QuarkSet;
      const registry = yield* InstalledQuarks;
      const states = yield* QuarkStates;
      const progress = yield* InstallProgress;
      const kit = yield* Kit;
      const secrets = yield* AgentSecrets;
      const agent = yield* Agent;
      const desk = yield* WebDesk;
      const looks = yield* Looks;
      const preferences = yield* ViewPreferences;
      const person = yield* Person;
      const cards = yield* Effect.context<Confirmations>();
      const scheduling = yield* Effect.context<
        Scheduler | SchedulerPorts | Scripts | QuarkStates
      >();
      const installed = Effect.map(set.load, ({ quarks }) => quarks);
      const thisComputer = yield* ThisComputer;
      const install = agentInstalls({
        installer,
        // Its task cancelled, as the person cancels it: nothing is built.
        change: (work) => changes.install(work),
        running: Ref.get(states.installed),
        state: SubscriptionRef.get(states.state),
        computerName: Effect.map(thisComputer.now, ({ name }) => name),
      });
      const remove = agentRemovals({
        home,
        installed,
        // Its quark gave up while an earlier change ran: nothing is removed.
        remove: (target, source) => changes.change(registry.remove(target, source)),
      });
      const switching = agentQuarkSwitch({
        installed,
        // Its quark gave up while an earlier change ran: nothing changes.
        setEnabled: (target, on) => changes.change(registry.setEnabled(target, on)),
      });
      const quarkChanges =
        yield* Effect.context<Effect.Services<ReturnType<typeof startQuarkAgain>>>();
      const restart = agentQuarkRestart({
        quarks: Effect.map(SubscriptionRef.get(states.state), ({ quarks }) => quarks),
        startAgain: (id) => Effect.provide(startQuarkAgain(id), quarkChanges),
      });
      const marketplace = agentMarketplaces({
        marketplaces: yield* Marketplaces,
        installer,
        installed,
      });
      const connections = yield* Connections;
      const remoteAccess = agentRemoteAccess(yield* Devices, {
        window: connections.window,
        // The same card as the person's own link: only they answer it.
        approves: onACard(yield* Confirmations),
      });
      const computing = yield* Computers;
      const updates = yield* Updates;
      const reached = agentComputers(computing, thisComputer, connections.window);
      const look = agentAppearance({
        looks,
        quarks: Effect.map(SubscriptionRef.get(states.state), ({ quarks }) => quarks),
        switches: yield* Permissions,
        told: (before) => connections.everyone("matter.appearance.onAgentChange", before),
      });
      /** The look the window paints in, for a page drawn hidden as it is shown. */
      const { painted } = looks;
      return MainRequests.of({
        install: (request, context) => Effect.provide(install(request, context), cards),
        remove: (request, context) => Effect.provide(remove(request, context), cards),
        switchQuark: (request, context) => Effect.provide(switching(request, context), cards),
        restartQuark: restart,
        marketplace: (request, context) => Effect.provide(marketplace(request, context), cards),
        secret: (request, context) => Effect.provide(secrets.ask(request, context), cards),
        schedule: (request, context) =>
          Effect.gen(function* () {
            const format = yield* preferences.value("timeFormat");
            return yield* agentSchedules(request, {
              ...context,
              clock: { format, locale },
            });
          }).pipe(Effect.provide(scheduling), Effect.provide(cards)),
        remoteAccess: remoteAccess.read,
        remoteAccessSet: (on, context) => Effect.provide(remoteAccess.set(on, context), cards),
        remoteAccessPair: remoteAccess.pair,
        // This computer's updates, for the read to say.
        computers: Effect.provideService(reached.read, Updates, updates),
        computerAdd: reached.add,
        computerRename: reached.rename,
        computerRemove: (name, context) => Effect.provide(reached.remove(name, context), cards),
        computerUpdate: (name, context) => Effect.provide(reached.update(name, context), cards),
        // With the ID it knows this computer by, which the row keeps: one
        // that can't say it now is refused as one that isn't answering.
        computerOn: (on) =>
          Effect.flatMap(reached.on(on), ({ computer }) =>
            computer
              ? Effect.map(computing.knownAs(computer.id), (device) => ({
                  id: computer.id,
                  name: computer.name,
                  device,
                }))
              : Effect.succeed(undefined),
          ),
        computerTool: (computer, call, withinMs) =>
          computing.tool(computer, call, Duration.millis(withinMs)),
        appearance: look.read,
        appearanceSet: look.set,
        installFailures: Effect.map(
          SubscriptionRef.get(progress.status),
          (status) => statusView(status).failed,
        ),
        kit: Effect.gen(function* () {
          const workshopProblem = yield* SubscriptionRef.get(kit.workshopProblem);
          return {
            kit: yield* SubscriptionRef.get(kit.state),
            ...(workshopProblem ? { workshopProblem } : {}),
          };
        }),
        source: (quarkId) => installer.writeSource(quarkId, join(workshopOf(home), quarkId)),
        upstream: (quarkId) => installer.writeUpstream(quarkId),
        updateOf: (quarkId) =>
          Effect.map(SubscriptionRef.get(progress.status), (status) => {
            const update = updateIn(status, quarkId);
            if (update && "upstream" in update)
              return {
                upstreamUpdate: {
                  commit: update.upstream.commit,
                  version: update.upstream.version,
                },
              };
            if (update && "newer" in update)
              return { updateNeedsNewerMatter: { version: update.newer.version } };
            return update && "commit" in update
              ? { update: { commit: update.commit, version: update.version } }
              : undefined;
          }),
        // A page drawn hidden is painted in the saved theme; one in the window, in the window's.
        drawPage: (html, seen) =>
          Effect.flatMap(painted, (snapshot) =>
            desk.drawPage({
              html,
              seen,
              theme: paletteTheme(resolveTheme(snapshot, snapshot.appearance.theme).theme.palette),
              look: { font: snapshot.appearance.font, shape: snapshot.appearance.shape },
            }),
          ),
        showPage: (conversation, page) =>
          Effect.asVoid(agent.toConversation(conversation, { kind: "page", page })),
        // Another computer's tree answers it, in the agent process; a call
        // that names no tree, or a start without its origin, reaches none.
        linked: (caller, call) => {
          const request = linkedRequestOf(caller, call);
          return request === undefined
            ? Effect.succeed(failedWith(new SubagentNoConversation()))
            : agent.linked(request);
        },
        // Its conversation's helpers answer it, in the agent process.
        subagent: (conversation, call) =>
          agent
            .toConversation(conversation, { kind: "subagent", call })
            .pipe(
              Effect.flatMap((read) =>
                Schema.decodeUnknownEffect(subagentResultSchema)(read).pipe(Effect.orDie),
              ),
            ),
        // A call's card goes to the conversation that made the call, in the
        // turn it ran when the call started.
        underCall: {
          // Bounded: the call's answer waits for it.
          turnNow: (to) => turnNow(agent, to),
          show: (to, shown) => Effect.ignore(agent.showUnderCall(to, shown)),
        },
        outsideTold: Effect.map(person.current, personLine),
        version,
        engines: Effect.gen(function* () {
          const view = yield* SubscriptionRef.get(agent.view);
          if (!view) return yield* new AgentUnavailable({});
          return ENGINE_CHOICES.map(({ id, name }) => ({
            id,
            name,
            state: engineState(view.engines[id]),
          }));
        }),
        engineOptions: (engine, held) =>
          Effect.gen(function* () {
            const read = yield* agent.engineOptions(engine, held ? true : undefined);
            if (read === null) return undefined;
            return yield* Schema.decodeUnknownEffect(agentEngineOptionsSchema)(read).pipe(
              Effect.orDie,
            );
          }),
      });
    }),
  );

/** How long a call's start waits to hear its conversation's turn. */
const TURN_NOW_WAIT = "5 seconds";

/** The turn `to` runs now, as its conversation says: none when it runs
 * none, or doesn't say within a moment. */
export const turnNow = (agent: Agent["Service"], to: ConversationAddress) =>
  agent.toConversation(to, { kind: "turn-now" }).pipe(
    Effect.map((said) => turnOf(said)),
    Effect.timeoutOption(TURN_NOW_WAIT),
    Effect.map((turn) => (Option.isSome(turn) ? turn.value : null)),
    Effect.orElseSucceed(() => null),
  );

/** The turn a conversation's `turn-now` answer names, if it names one. */
function turnOf(said: unknown): string | null {
  if (typeof said !== "object" || said === null || !("turn" in said)) return null;
  return typeof said.turn === "string" ? said.turn : null;
}
