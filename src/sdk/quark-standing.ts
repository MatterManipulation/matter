import type { QuarkDescriptor } from "./contracts.ts";

/** What a person waits for while a quark can't show itself yet: it starting,
 * or stopping on its way to starting again; this Matter building it again; or
 * Reload binding its UI again. */
export type QuarkWait = "starting" | "building" | "reloading";

/** The person's words for how a quark stands, one wording for each state
 * wherever it shows: its windows and settings pages, its cards and gluons,
 * and its page in Settings. */
export const standingWords = {
  wait: (wait: QuarkWait, title: string) =>
    wait === "building"
      ? `Getting ${title} ready…`
      : `${wait === "starting" ? "Starting" : "Reloading"} ${title}…`,
  off: (title: string) => `${title} is off`,
  unavailable: (title: string) => `${title} is unavailable`,
  /** This Matter couldn't build it again: nothing of it started. */
  notReady: (title: string) => `${title} isn't ready for this Matter`,
};

/** Whether an installed quark runs now, or why not, in the person's words:
 * what its gluons' rows, a search of its gluons and its page in Settings each
 * say while it can't answer. */
export type QuarkStanding =
  | { kind: "up" }
  /** It runs soon: it starts, or this Matter builds it again. */
  | { kind: "waiting"; text: string }
  /** The person turned it off, and may turn it on. */
  | { kind: "off" }
  /** It stopped, failed or can't run. */
  | { kind: "down"; text: string };

export function quarkStanding(quark: QuarkDescriptor): QuarkStanding {
  const { title } = quark.manifest;
  if (quark.rebuild && !quark.rebuild.failed)
    return { kind: "waiting", text: standingWords.wait("building", title) };
  // A quark stops on its way to starting again, after an update or a fix,
  // so stopping is a wait: on its way off, disabled follows at once.
  if (quark.status === "starting" || quark.status === "stopping")
    return { kind: "waiting", text: standingWords.wait("starting", title) };
  if (quark.status === "disabled") return { kind: "off" };
  if (quark.status !== "ready")
    return {
      kind: "down",
      text: quark.rebuild?.failed
        ? standingWords.notReady(title)
        : standingWords.unavailable(title),
    };
  return { kind: "up" };
}

/** Why a quark that is on can't run, in one line, as its page in Settings
 * and Settings → Quarks say it: undefined while it runs, waits or is off. */
export function downLine(quark: QuarkDescriptor): string | undefined {
  const standing = quarkStanding(quark);
  if (standing.kind !== "down") return undefined;
  const why = quark.error ?? quark.rebuild?.failed?.message;
  return why ? `${standing.text}: ${why}` : `${standing.text}.`;
}
