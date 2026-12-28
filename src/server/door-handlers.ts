import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { Connections } from "../door/connections.ts";
import type { Devices } from "../door/devices.ts";
import type { Answers } from "../door/dispatch.ts";
import type { AppServers } from "../home/app-servers.ts";
import type { ThisComputer } from "../home/computer.ts";
import { workshopOf } from "../home/conversation-files.ts";
import { Home } from "../home/home.ts";
import type { HomeFiles } from "../home/home-files.ts";
import type { Onboarding } from "../home/onboarding.ts";
import type { Permissions } from "../home/permissions.ts";
import type { Person } from "../home/person.ts";
import type { AgentPreferences, ViewPreferences } from "../home/preferences.ts";
import type { InstalledQuarks } from "../home/registry.ts";
import type { Installer } from "../installer/installer.ts";
import type { Marketplaces } from "../installer/marketplaces.ts";
import type { InstallProgress } from "../installer/status.ts";
import type { ProcessLedger } from "../owned-process.ts";
import type { AgentTools } from "../quark-host/agent-tools.ts";
import type { Gluons } from "../quark-host/gluon-hub.ts";
import type { QuarkLogs } from "../quark-host/quark-log.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { Router } from "../quark-host/router.ts";
import { Tasks } from "../quark-host/tasks.ts";
import type { Updates } from "../updates/updates.ts";
import type { About } from "./about.ts";
import { Agent } from "./agent.ts";
import { makeCodexDirectory, registerAgentIpc } from "./agent-handlers.ts";
import type { AgentSecrets } from "./agent-secrets.ts";
import type { Attachments } from "./attachments.ts";
import type { ChooserDesk } from "./choosers.ts";
import type { Computers } from "./computers.ts";
import { registerComputersIpc } from "./computers-handlers.ts";
import type { Confirmations } from "./confirmations.ts";
import { makeFolderListings, registerConversationIpc } from "./conversation-handlers.ts";
import type { OpenDesk, UpdateDesk, WindowDesk } from "./desks.ts";
import { registerDevicesIpc } from "./devices-handlers.ts";
import { listFolder } from "./folder-listing.ts";
import { ForksInProgress } from "./forks-in-progress.ts";
import type { FoundComputers } from "./found-computers.ts";
import { registerHostIpc } from "./host-handlers.ts";
import type { MatterSite } from "./installer-layers.ts";
import { registerMarketplaceIpc } from "./marketplace-handlers.ts";
import type { AppDocuments } from "./mcp-apps.ts";
import type { Palettes } from "./palette.ts";
import type { PersonSkills } from "./person-skills.ts";
import type { QuarkChanges } from "./quark-changes.ts";
import { registerQuarkIpc } from "./quark-handlers.ts";
import type { QuarkNotices } from "./quark-notifications.ts";
import type { QuarkSet } from "./quarks.ts";
import type { Rebuilds } from "./rebuilds.ts";
import { receiveFile } from "./received.ts";
import { Scheduler } from "./scheduler.ts";
import { registerSettingsIpc } from "./settings-handlers.ts";
import { registerShellIpc } from "./shell-handlers.ts";
import { registerSkillsIpc } from "./skills-handlers.ts";
import type { SkillsSync } from "./skills-sync.ts";
import type { Looks } from "./themes.ts";
import { ToldStates } from "./told-states.ts";

/** What the handlers behind the door reach: the server's owners, and the
 * desk services for what only a desktop can do. */
export type Handled =
  | About
  | Agent
  | AgentSecrets
  | AgentTools
  | AppDocuments
  | AppServers
  | Attachments
  | ChooserDesk
  | Computers
  | FoundComputers
  | Confirmations
  | Connections
  | Devices
  | Gluons
  | Home
  | HomeFiles
  | InstalledQuarks
  | Installer
  | InstallProgress
  | Looks
  | Marketplaces
  | MatterSite
  | Onboarding
  | OpenDesk
  | Palettes
  | Permissions
  | Person
  | PersonSkills
  | SkillsSync
  | ViewPreferences
  | AgentPreferences
  | ProcessLedger
  | QuarkChanges
  | QuarkLogs
  | QuarkNotices
  | QuarkSet
  | QuarkStates
  | Rebuilds
  | Router
  | Tasks
  | ThisComputer
  | UpdateDesk
  | Updates
  | WindowDesk;

/**
 * The door's handlers, by domain, with no Electron in them or under them:
 * what only a desktop can do they ask of a desk service. What needs Matter's
 * `BrowserWindow` (its own state, the quark windows and pages it shows,
 * dictation's field) the shell registers beside these (`ipc.ts`).
 */
export const registerDoorHandlers = (door: Answers<Handled>) =>
  Effect.gen(function* () {
    const { answer } = door;
    const { installed } = yield* QuarkStates;
    registerHostIpc(door);
    registerQuarkIpc(answer);
    registerMarketplaceIpc(answer);
    const { path: home } = yield* Home;
    registerConversationIpc(answer, yield* makeFolderListings(workshopOf(home)));
    const agent = yield* Agent;
    registerAgentIpc(answer, {
      agent,
      directory: yield* makeCodexDirectory(agent, home),
      forks: yield* ForksInProgress,
      home,
      quarks: () => Ref.getUnsafe(installed),
      askFork: (yield* Router).askFork,
      schedules: yield* Scheduler,
      toldStates: yield* ToldStates,
      tasks: yield* Tasks,
    });
    registerSettingsIpc(answer, door.read);
    registerSkillsIpc(answer);
    registerDevicesIpc(door);
    registerComputersIpc(door);
    // Where quarks run and their folders are, whichever device the page is on.
    door.read("matter.machine", Effect.succeed(process.platform));
    answer("matter.folders.list", (ask) => listFolder(ask));
    answer("matter.files.receive", ({ name, bytes }) =>
      Home.use((home) => receiveFile(home.path, name, bytes)),
    );
    registerShellIpc(answer);
  });
