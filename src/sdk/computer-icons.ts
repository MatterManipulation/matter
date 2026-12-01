import * as Schema from "effect/Schema";

/** The kinds of computer a person picks an icon from, as T3 Code names its
 * machine kinds; each is drawn by Matter's glyph of the same kind
 * (`ComputerMark`). */
export const COMPUTER_ICONS = [
  "server",
  "cloud",
  "linux",
  "desktop",
  "laptop",
  "mac-mini",
  "mac-studio",
] as const;

/** A computer's icon: the kind the person picked for it, else the one its
 * system gives it (`detectedIcon`). */
export type ComputerIcon = (typeof COMPUTER_ICONS)[number];

export const ComputerIconSchema = Schema.Literals(COMPUTER_ICONS);

/** What a person calls each kind, where they pick one. */
export const COMPUTER_ICON_LABELS: Readonly<Record<ComputerIcon, string>> = {
  server: "Server",
  cloud: "Cloud VM",
  linux: "Linux/WSL",
  desktop: "Desktop",
  laptop: "Laptop",
  "mac-mini": "Mini PC",
  "mac-studio": "Workstation",
};

/**
 * The icon a computer has until the person picks one, from the system it
 * runs on, as a computer says it (`${process.platform}-${process.arch}`):
 * a server's on Linux, as T3 Code's where it can tell no more, the desktop's
 * on every other. Matter reads nothing more of the machine, so a laptop
 * isn't told from a desktop.
 */
export const detectedIcon = (platform: string): ComputerIcon =>
  platform.startsWith("linux-") ? "server" : "desktop";
