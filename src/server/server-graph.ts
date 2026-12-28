import { homedir } from "node:os";
import { join } from "node:path";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { antigravitySkillsDir } from "../agent/drivers/antigravity-skills.ts";
import { claudeSkillsDir } from "../agent/drivers/claude-skills.ts";
import { codexSkillsDir } from "../agent/drivers/codex-skills.ts";
import { opencodeSkillsDir } from "../agent/drivers/opencode-skills.ts";
import { piSkillsDir } from "../agent/drivers/pi-skills.ts";
import type { DeskService } from "../contract/desk.ts";
import type { ServerStart } from "../contract/server.ts";
import { Connections } from "../door/connections.ts";
import { type DeskGone, deskOf } from "../door/desk.ts";
import { DeskEvents } from "../door/desk-events.ts";
import { Devices } from "../door/devices.ts";
import { StartSecret } from "../door/start-secret.ts";
import { tailscale } from "../door/tailnet.ts";
import { Home } from "../home/home.ts";
import type { HomeFiles } from "../home/home-files.ts";
import { Permissions } from "../home/permissions.ts";
import { RecordedProcesses } from "../home/processes.ts";
import { homeServices, homeServicesOn } from "../home/services.ts";
import { packageRuntime } from "../installer/package-runtime.ts";
import { Repositories } from "../installer/repositories.ts";
import { InstallProgress } from "../installer/status.ts";
import { endpointLayer } from "../quark-host/endpoint.ts";
import { EndpointAccess } from "../quark-host/endpoint-access.ts";
import { MatterTools } from "../quark-host/matter-tools.ts";
import { mainPoller } from "../quark-host/poller.ts";
import { hostLayer, QuarkHost } from "../quark-host/quark-host.ts";
import { matterLog, QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { Scripts } from "../quark-host/scripts.ts";
import { Tasks } from "../quark-host/tasks.ts";
import { failureAccount } from "../sdk/errors.ts";
import { personSkillsFolder } from "../sdk/person-skills-folder.ts";
import { About } from "./about.ts";
import { Agent } from "./agent.ts";
import { agentLayer, agentNewsLayer, schedulerLayer } from "./agent-layers.ts";
import { AgentSecrets } from "./agent-secrets.ts";
import { Attachments } from "./attachments.ts";
import { Attention, AttentionDesk, QuietTurns } from "./attention.ts";
import { ChooserDesk } from "./choosers.ts";
import { ComputerAgents } from "./computer-agents.ts";
import { Computers, type Reach } from "./computers.ts";
import { Confirmations } from "./confirmations.ts";
import { OpenDesk, UpdateDesk, WebDesk, WindowDesk } from "./desks.ts";
import { Dictation } from "./dictation.ts";
import { DictationDesk } from "./dictation-desk.ts";
import { DictationEngine } from "./dictation-engine.ts";
import { FoundComputers } from "./found-computers.ts";
import { hostPortsLayer } from "./host-ports.ts";
import { installerLayer, MatterSite, rebuildsLayer, updatesLayer } from "./installer-layers.ts";
import { Kit } from "./kit.ts";
import { loopbackOffersLayer } from "./loopback-offers.ts";
import { LoopbackPorts } from "./loopback-ports.ts";
import { LoopbackProxy } from "./loopback-proxy.ts";
import { MainNews } from "./main-news.ts";
import { mainRequestsLayer } from "./main-requests.ts";
import { AppDocuments } from "./mcp-apps.ts";
import { OwnPorts } from "./own-ports.ts";
import { Palettes } from "./palette.ts";
import { type OwnSkillsFolders, PersonSkills } from "./person-skills.ts";
import { QuarkChanges } from "./quark-changes.ts";
import { QuarkNotices } from "./quark-notifications.ts";
import { QuarkSet } from "./quarks.ts";
import { Rebuilds } from "./rebuilds.ts";
import { RemoteUpdate } from "./remote-update.ts";
import { Scheduler } from "./scheduler.ts";
import { ServedPackages } from "./served-packages.ts";
import { SkillsSync } from "./skills-sync.ts";
import { Looks } from "./themes.ts";
import { ToldStates } from "./told-states.ts";
import { WebRoutes } from "./web-routes.ts";
import { windowDoorLayer } from "./window-door.ts";
import { Windows } from "./window-handlers.ts";
import { windowPushesLayer } from "./window-pushes.ts";

/** What the server's services log is a line of Matter's log, on stderr and
 * in `<home>/logs/_matter.log`, a failure's cause under it. */
const logged = (home: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const run = yield* FiberSet.makeRuntime<never>();
      const file = matterLog(home);
      return Logger.layer([
        Logger.make(({ message, cause }) => {
          const line = (Array.isArray(message) ? message : [message]).map(String).join(" ");
          console.error(`[matter] ${line}`);
          run(file.write(cause.reasons.length ? `${line}\n${Cause.pretty(cause)}` : line));
        }),
      ]);
    }),
  );

/** A desk service only told, never asked: each member, with no desk to
 * hear it, does nothing. */
const told = (service: DeskService<"attention", DeskGone>): DeskService<"attention"> => ({
  badge: (count) => Effect.ignore(service.badge(count)),
  notify: (id, note) => Effect.ignore(service.notify(id, note)),
  close: (id) => Effect.ignore(service.close(id)),
  attend: Effect.ignore(service.attend),
  nudge: Effect.ignore(service.nudge),
  front: Effect.ignore(service.front),
});

/** What only a desktop can do, as the server's owners ask it: each a call of
 * the desk's connection, failing `DESK_UNAVAILABLE` at once while none is
 * connected; attention is only told. Dictation's key and mic, as the desk
 * tells them, come with its calls. */
const desksOverSocket = Layer.effectContext(
  Effect.gen(function* () {
    const connections = yield* Connections;
    const events = yield* DeskEvents;
    return Context.make(AttentionDesk, told(deskOf(connections, "attention"))).pipe(
      Context.add(ChooserDesk, deskOf(connections, "chooser")),
      Context.add(OpenDesk, deskOf(connections, "open")),
      Context.add(WindowDesk, deskOf(connections, "window")),
      Context.add(UpdateDesk, deskOf(connections, "update")),
      Context.add(WebDesk, deskOf(connections, "web")),
      Context.add(DictationDesk, {
        ...deskOf(connections, "dictation"),
        events: events.dictation,
      }),
    );
  }),
);

/** What the server's owners are built from: its start values, and in a
 * test the home's one writer, to watch; the home's own by default. */
export interface OwnersConfig extends ServerStart {
  readonly files?: Layer.Layer<HomeFiles, never, Home>;
  /** Where another computer's origin is asked; the origin itself by default. */
  readonly reach?: Reach;
  /** Where the person's skills live, and each agent's own (tests pass temporary
   * folders so they never touch `~/.agents`, `~/.claude` and the like). */
  readonly skillsRoot?: string;
  readonly ownSkills?: OwnSkillsFolders;
  /** Called once under `home.lock`, just before a restore begins, so the shell
   * can show its notice before the server listens. */
  readonly onRestoring?: () => Effect.Effect<void>;
}

/** The home: its files at this Matter's format (restored first if a migration
 * is pending and this server runs under the shell), held by this graph alone,
 * then Matter's log, each store and paired devices. */
const homeLayer = (config: OwnersConfig) =>
  Devices.layer.pipe(
    Layer.provideMerge(config.files ? homeServicesOn(config.files) : homeServices),
    Layer.provideMerge(logged(config.home)),
    Layer.provideMerge(
      Home.layer(config.home, {
        mayRestore: config.shell,
        ...(config.onRestoring ? { onRestoring: config.onRestoring } : {}),
      }),
    ),
  );

/** Main's own, which need nothing it builds later: the endpoint listening
 * from the start, the connections to the door and what the desk tells and
 * does, the cards the person answers in them, web routes and app documents,
 * the palette and attachments. */
const windowAndAccess = Layer.mergeAll(
  EndpointAccess.layer,
  OwnPorts.layer,
  loopbackOffersLayer,
  mainPoller,
  MainNews.layer,
  ToldStates.layer,
  ServedPackages.layer,
  InstallProgress.layer,
  Attachments.layer,
  Palettes.layer,
  Confirmations.layer,
  Layer.mergeAll(AppDocuments.layer, WebRoutes.layer).pipe(
    Layer.provideMerge(desksOverSocket),
    Layer.provideMerge(Layer.mergeAll(Connections.layer, DeskEvents.layer)),
  ),
  // What a Matter that died on this home left running and couldn't be ended.
  Layer.effectDiscard(
    Effect.flatMap(RecordedProcesses, ({ stillRunning }) =>
      Effect.forEach(stillRunning, (failure) =>
        Effect.logError(`What an earlier Matter left running: ${failureAccount(failure)}`),
      ),
    ),
  ),
);

/** The host's published state, from the set Matter started on and the
 * person's allowed actions as saved. */
const statesLayer = Layer.unwrap(
  Effect.gen(function* () {
    const { initial } = yield* QuarkSet;
    const permissions = yield* (yield* Permissions).current;
    return QuarkStates.layer({ installed: initial.quarks, permissions });
  }),
);

/** The quark host's family. Its processes run on Electron's own binary as
 * Node, with the PATH the kit read: their launch is read once the kit has. */
const hostFamily = (config: OwnersConfig) =>
  Layer.unwrap(
    Effect.map(RecordedProcesses, ({ unmovedRecords }) =>
      hostLayer({
        launch: {
          node: config.node,
          entry: join(config.root, "dist", "quark-host", "quark-process.mjs"),
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        },
        processes: unmovedRecords,
      }),
    ),
  );

/** The person's own: Matter's agent, dictation, what waits for them and
 * what quarks tell them. */
const personLayer = (config: OwnersConfig) =>
  Layer.mergeAll(
    agentLayer(config),
    Layer.unwrap(Effect.map(Home, ({ path }) => Dictation.layer(path))).pipe(
      Layer.provide(
        DictationEngine.layer({
          node: config.node,
          entry: join(config.root, "dist", "dictation", "engine-process.mjs"),
        }),
      ),
    ),
    QuietTurns.layer.pipe(Layer.provideMerge(Attention.layer)),
    QuarkNotices.layer,
  );

/** What starts once everything is built: the schedules, once the notices of
 * turns that end listen, and the quarks. A quark that starts or stops may
 * take a run that waited for it. */
const startLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const schedules = yield* Scheduler;
    const host = yield* QuarkHost;
    const states = yield* QuarkStates;
    const agent = yield* Agent;
    yield* schedules.start(yield* Scripts);
    yield* Stream.drop(SubscriptionRef.changes(states.state), 1).pipe(
      Stream.runForEach(() => schedules.check),
      Effect.forkScoped,
    );
    // A failure stands over the host's state.
    yield* host.start.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : host.failed(Cause.squash(cause)),
      ),
      Effect.forkScoped,
    );
    // Quitting asks every quark to stop before it waits for that start: one
    // still starting is told at once, not after the start's own deadline.
    yield* Effect.addFinalizer(() => host.stop());
    // Added after, so it runs before: the quit is marked before any quark
    // stops, and a turn their agents run ends cut off by it, not as their
    // quark stopped. This layer's finalizers are the graph's first, the
    // desk still connected under them.
    yield* Effect.addFinalizer(() => agent.quitting);
  }),
);

const skillsRootFor = (config: OwnersConfig) => config.skillsRoot ?? personSkillsFolder(homedir());

/** The agent process, and so each engine, gets main's environment. */
const ownSkillsFor = (config: OwnersConfig): OwnSkillsFolders =>
  config.ownSkills ?? {
    claude: claudeSkillsDir(process.env, homedir()),
    codex: codexSkillsDir(process.env, homedir()),
    opencode: opencodeSkillsDir(process.env, homedir()),
    pi: piSkillsDir(process.env, homedir()),
    antigravity: antigravitySkillsDir(homedir()),
  };

/**
 * Everything the server owns but its door and what starts once all is
 * built, as one graph: what an owner uses is built before it and released
 * after it, so stopping (the runtime's disposal) ends dependents before
 * what they use.
 */
const ownedLayer = (config: OwnersConfig) =>
  Layer.mergeAll(
    agentNewsLayer,
    windowPushesLayer,
    rebuildsLayer,
    ComputerAgents.layer,
    LoopbackPorts.layer,
    LoopbackProxy.layer,
  ).pipe(
    Layer.provideMerge(
      // The routes serve Matter's own tools beside quarks', and close before them.
      endpointLayer.pipe(
        Layer.provideMerge(MatterTools.layer(skillsRootFor(config))),
        Layer.provideMerge(Tasks.layer),
      ),
    ),
    Layer.provideMerge(mainRequestsLayer(config.locale, config.loader.version)),
    Layer.provideMerge(
      Layer.mergeAll(
        config.reach ? FoundComputers.layerWith(tailscale, config.reach) : FoundComputers.layer,
        SkillsSync.layer(skillsRootFor(config)),
      ),
    ),
    Layer.provideMerge(config.reach ? Computers.layerWith(config.reach) : Computers.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        RemoteUpdate.layer,
        About.layer(config.root),
        PersonSkills.layer(skillsRootFor(config), ownSkillsFor(config)),
      ),
    ),
    Layer.provideMerge(updatesLayer(config.loader)),
    Layer.provideMerge(installerLayer(config.node)),
    Layer.provideMerge(QuarkChanges.layer),
    Layer.provideMerge(
      Layer.mergeAll(
        AgentSecrets.layer,
        Layer.unwrap(Effect.map(MatterSite, (site) => Repositories.layer(site))),
      ).pipe(Layer.provideMerge(MatterSite.layer)),
    ),
    Layer.provideMerge(hostFamily(config)),
    Layer.provideMerge(hostPortsLayer),
    Layer.provideMerge(schedulerLayer),
    Layer.provideMerge(Layer.mergeAll(personLayer(config), Windows.layer)),
    Layer.provideMerge(Looks.layer(join(config.root, "dist", "themes"))),
    Layer.provideMerge(Layer.mergeAll(statesLayer, QuarkLogs.layer)),
    Layer.provideMerge(QuarkSet.layer(join(config.root, "dist", "preinstalled"))),
    Layer.provideMerge(Rebuilds.layer(packageRuntime())),
    Layer.provideMerge(Kit.layer({ root: config.root, node: config.node })),
    Layer.provideMerge(windowAndAccess),
    Layer.provideMerge(homeLayer(config)),
  );

/** The server's owners, started, without the door: what a test builds on
 * Node, where no desk is connected unless it connects one. */
export const ownersLayer = (config: OwnersConfig) =>
  startLayer.pipe(Layer.provideMerge(ownedLayer(config)));

/**
 * The server, as one layer, built from its start values alone: its owners,
 * then the door with every request of the window and every event of the
 * desk, on its listener, then what starts. Stopping it marks the quit for
 * Matter's agents and ends the quarks while the desk is still connected, so
 * it answers what they ask on the way down, then the door, then the rest. The desk connects to
 * it with the door's desk ticket and port and the start-up secret
 * (`WindowDoor`, `StartSecret`).
 */
export const serverLayer = (config: OwnersConfig) =>
  startLayer.pipe(
    Layer.provideMerge(
      windowDoorLayer({
        uiRoot: join(config.root, "dist", "renderer"),
        development: config.development,
      }),
    ),
    Layer.provideMerge(ownedLayer(config)),
    // Made at start, held only in memory: the listener answers what the
    // page loads only to the shell's handler, which carries it.
    Layer.provideMerge(StartSecret.layer),
  );
