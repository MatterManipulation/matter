import type { WindowLocation } from "@matter/ui";
import type { ComponentType } from "react";
import type { BackgroundProps } from "./backgrounds.ts";
import type { manifestObject } from "./build/manifest.ts";
import type { CardSurfaceProps } from "./cards.ts";
import type { QuarkSourceView } from "./desktop.ts";
import type { DraftHandoff } from "./draft-handoff.ts";
import type { Problem } from "./errors.ts";
import type { SettingsPageKey } from "./keys.ts";
import type { SaidNeed, SetupNeed } from "./setup.ts";

/** Installation -> permission IDs decided by the person: `true` allowed, `false`
 * explicitly turned off or declined, absent undecided. */
export type PermissionGrants = Readonly<Record<string, Readonly<Record<string, boolean>>>>;
/** What the person allows agents to do as them: each quark's allowed
 * actions, and Matter's own "Let agents see Matter's windows" and "Change
 * Matter's look", on until turned off. */
export interface Permissions {
  readonly installations: PermissionGrants;
  readonly seeWindows: boolean;
  /** "Change Matter's look": on unless `false`, so a file from before it
   * reads as it did and one where it is on reads in a Matter before it. */
  readonly changeLook?: false;
  /** `permissions.json` couldn't be read as Matter started: every action is
   * off, none is undecided, and no card asks to turn one on. Never stored. */
  readonly unreadable?: true;
}
/** A quark's installed manifest, as its schema reads it. */
export type QuarkManifest = typeof manifestObject.Type;
export type QuarkSkill = NonNullable<QuarkManifest["skills"]>[number];
/** What a quark is doing now, as Matter reads it. */
type QuarkStatus = "starting" | "ready" | "stopping" | "unavailable" | "failed" | "disabled";
/** A ready quark's run: its process's run, a number no other start of this
 * Matter's quarks takes, before or after Matter itself starts again, or `"none"` for a quark with no backend, which nothing of
 * runs and which is ready as installed. "Ready, with a backend, and no run"
 * can't be written. */
export type QuarkRun = number | "none";
/** A quark as Matter reads it now. */
export type QuarkDescriptor = QuarkDescriptorFields &
  (
    | { status: "ready"; run: QuarkRun }
    | {
        status: Exclude<QuarkStatus, "ready">;
        /** Its run, once its process has started (a new one is a restart,
         * though the states between may reach a window in one update), or
         * `"none"` kept from a quark with no backend that was ready. */
        run?: QuarkRun;
      }
  );
interface QuarkDescriptorFields {
  installation: string;
  /** The package it runs, which a request the person makes from what they
   * see carries, so a replacement meanwhile refuses it. */
  revision: string;
  manifest: QuarkManifest;
  enabled: boolean;
  /** Why it doesn't run, as the person reads it. */
  error?: string;
  /** Why, as its process or the tools said it, for agents (`matter_quarks({ quark })`,
   * an install's answer); no screen shows it. */
  detail?: string;
  /** Unavailable only because another Matter's kit built its package: Matter is
   * building it again by itself, or that build `failed`. */
  rebuild?: { failed?: Problem };
  warnings?: string[];
  /** Where it was installed from. */
  source: QuarkSourceView;
  /** Where its contract's modules are, for a provider that offers one. */
  contractFolder?: string;
  /** Where its skills' folders are, for a quark that has any. */
  skillsFolder?: string;
  /** Where its UI loads from; absent for a quark without one. */
  rendererUrl?: string;
  /** Its UI's stylesheets, from the same package as `rendererUrl`. */
  styleUrls?: string[];
  iconUrl?: string;
  /** What its running process last said it still needs (`Setup.needs`), in
   * its order; absent when nothing is, and once that process stops. */
  setup?: SaidNeed[];
}
export interface FilePickerRequest {
  title?: string;
  extensions?: string[];
}
export interface SaveFileRequest extends FilePickerRequest {
  /** The file name the dialog starts with. */
  suggestedName?: string;
}
export interface QuarkClient {
  /** Opens this quark's Overview, or its Settings tab at a settings page by
   * the ID quark.json's `settingsPages` gives it, or at `setting`, named as
   * `Setup.needs` names a row. */
  openSettings(
    section?: SettingsPageKey | { readonly setting: NonNullable<SetupNeed["setting"]> },
  ): void;
  pickDirectory(title?: string): Promise<string | null>;
  /** The absolute path of a file the person picks, any kind and size, for the
   * backend to read; `fileUrl` shows it in the window. Null when they cancel. */
  pickFile(request?: FilePickerRequest): Promise<string | null>;
  /** Where the person wants a file saved, for the backend to write; null when they cancel. */
  pickSaveFile(request?: SaveFileRequest): Promise<string | null>;
  /** The path of a file the person dropped on the window, from the drop's
   * `dataTransfer.files`, on the disk of the device in front of them; null
   * for one that isn't on it, and wherever they aren't at the quark's
   * computer. For a path the backend reads, use `placeFile`. */
  pathOf(file: File): string | null;
  /** A file the person dropped or pasted on the window, as a path on the
   * quark's computer for the backend to read: its own path where they are at
   * that computer, else a new copy sent there and kept, of a file up to 32
   * MB. Rejects coded, in words naming that computer: away
   * (COMPUTER_UNREACHABLE), too large (FILE_TOO_LARGE), or a folder or
   * anything else the device can't read (NOT_A_FILE). */
  placeFile(file: File): Promise<string>;
  /** The link to the file at absolute `path` in the window: an image, a
   * video, a frame, or `fetch` for its bytes. */
  fileUrl(path: string): string;
  /** Opens a file in the app the person's system opens it with. */
  openPath(path: string): Promise<void>;
  /** Shows a file in Finder (Explorer, the file manager). */
  showInFolder(path: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  /** Puts what the person collected into the message they're writing to an
   * agent, by `to`'s address (Matter's agent's without one), beside their
   * words, which it never changes, and shows that conversation; nothing is
   * sent. Resolves once it is all there, the person's to send or remove;
   * rejects coded, having changed nothing, when it doesn't fit the message
   * (DRAFT_FULL), or that agent is gone (AGENT_GONE). */
  handToDraft(handoff: DraftHandoff): Promise<void>;
}
/** What Matter hands every component it draws of a quark. Whether the
 * quark runs now is in what the window hooks answer. */
export interface QuarkViewProps {
  client: QuarkClient;
}
/** What Matter hands a gluon kind's component wherever the item is held:
 * the ID of the item it draws, and `open`, which brings the person to a
 * place in its quark's window. Its services and live state are its
 * window's. `defineUi` gives the quark's own component `GluonProps`. */
export interface GluonSurfaceProps extends QuarkViewProps {
  id: string;
  /** A small look at the item, or room to use it. */
  place: "preview" | "pane";
  /** Matter already supplies the action to the owner's window. */
  framed: boolean;
  open(at: WindowLocation): void;
}
/** See docs/quark-contract.md for activation, cancellation, and lifetime rules. */
export interface QuarkUi {
  /** What its windows show; a quark with no window has none. */
  View?: ComponentType<QuarkViewProps>;
  /** Each settings page, by the ID quark.json's `settingsPages` gives it. */
  settingsPages?: Readonly<Record<string, ComponentType<QuarkViewProps>>>;
  /** Quark-owned background UI, mounted once while its runtime is ready, in
   * Matter's own window of its computer alone. */
  Controller?: ComponentType<QuarkViewProps>;
  /** What the stage behind the windows can show, by the names quark.json's
   * `backgrounds` gives them. */
  backgrounds?: Readonly<Record<string, ComponentType<BackgroundProps>>>;
  /** Its cards, by the names of their views, drawn under the calls of the
   * tools that name them. */
  cards?: Readonly<Record<string, ComponentType<CardSurfaceProps>>>;
  /** Its gluon kinds' components, by the names of their views, each drawing
   * one of its items wherever it is held. */
  gluons?: Readonly<Record<string, ComponentType<GluonSurfaceProps>>>;
}
export interface QuarkUiModule {
  default: QuarkUi;
}
export interface MatterState {
  quarks: QuarkDescriptor[];
  permissions: Permissions;
  hostStatus: "starting" | "ready" | "stopping" | "unavailable" | "failed" | "stopped";
  hostError?: string;
}
