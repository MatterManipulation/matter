import * as Layer from "effect/Layer";
import { ProcessLedger } from "../owned-process.ts";
import { AppServers } from "./app-servers.ts";
import { Appearance } from "./appearance.ts";
import { ThisComputer } from "./computer.ts";
import type { Home } from "./home.ts";
import { HomeFiles } from "./home-files.ts";
import { NotificationAnswers } from "./notifications.ts";
import { Onboarding } from "./onboarding.ts";
import { Permissions } from "./permissions.ts";
import { Person } from "./person.ts";
import { AgentPreferences, ViewPreferences } from "./preferences.ts";
import { RecordedProcesses } from "./processes.ts";
import { InstalledQuarks } from "./registry.ts";
import { Schedules } from "./schedules.ts";
import { QuarkSecrets } from "./secrets.ts";

/** What main holds of Matter's home, over the home it opened: each file's
 * one owner, read as the layer is built, all writing through `files` (a test
 * watches what is written, and when). */
export const homeServicesOn = (files: Layer.Layer<HomeFiles, never, Home>) =>
  Layer.mergeAll(
    AgentPreferences.layer,
    AppServers.layer,
    Appearance.layer,
    InstalledQuarks.layer,
    NotificationAnswers.layer,
    Onboarding.layer,
    Permissions.layer,
    Person.layer,
    ProcessLedger.layer,
    QuarkSecrets.layer,
    Schedules.layer,
    ThisComputer.layer,
    ViewPreferences.layer,
  ).pipe(Layer.provideMerge(Layer.mergeAll(files, RecordedProcesses.layer)));

/** The home's owners, writing through its one `HomeFiles`. */
export const homeServices = homeServicesOn(HomeFiles.layer);
