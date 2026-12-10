import { type Adds, lineOf, type Standing, standingWords } from "../contract/computers.ts";
import { triedAgain } from "./reach.ts";
import type { ComputerRecord } from "./shell/computers.ts";
import type { ShownTry } from "./use-trying.ts";

/** What every place that says where the page stands with a computer says
 * while the device has no network: one line for every computer it explains.
 * Only a phone is ever offline. */
export const OFFLINE = {
  short: "Offline",
  said: "This phone is offline.",
  check: "Check that Wi-Fi or mobile data is on.",
} as const;

/** Whether the device being offline explains where it stands with a
 * computer: what isn't connected, but for a computer that no longer lets this
 * device in, at whose address another computer answers, or one turned off
 * here, which stay true whatever the network does and are what the person
 * acts on. */
const offlineExplains = (standing: Standing): boolean =>
  standing.kind !== "connected" &&
  standing.kind !== "updated" &&
  standing.kind !== "off" &&
  standing.kind !== "unpaired" &&
  standing.kind !== "another";

/** The one act a computer's state asks for: Update (or Update this
 * computer), Pair again, Turn on, Try now, or none. */
type Act = "update" | "pairAgain" | "turnOn" | "tryNow" | "none";

/** Where the device asking stands: how it adds a computer, whether it has a
 * network, and whether it is Matter's window, which alone updates or turns a
 * computer on. */
export interface Asking {
  readonly adds: Adds;
  readonly online: boolean;
  readonly link: boolean;
}

/** A computer as every place says it (`present`). */
export interface Presented {
  /** Where it stands. */
  readonly standing: Standing;
  /** In the words every place says it in (`standingWords`); `OFFLINE` where
   * the device being offline explains it. */
  readonly words: { readonly short: string; readonly said: string; readonly check?: string };
  /** Its row's line, and the agent's: where it stands, then what to check. */
  readonly line: string;
  /** The device being offline explains it: the page's one offline line says
   * it in its place, with nothing to try. */
  readonly offline: boolean;
  /** Whether a line for it shows where only a computer that isn't well is
   * said (home, a window that reads everywhere): not while connected or just
   * updated, nor while it connects for the first time. */
  readonly shows: boolean;
  /** Its one act. */
  readonly act: Act;
  /** Its words say a wait under way (connecting, or a phone's app getting
   * its page), which every place draws with the waiting dots. */
  readonly waits: boolean;
  /** Try now, where its reach tries it again by itself, no try is under
   * way, no press of its Update waits on it, and the network doesn't explain
   * it: the same in its row, home's line and a window's. */
  readonly tryNow?: () => void;
}

/**
 * Where it stands: off here before all; then a press of its Update within
 * its bound, where connected beats everything (`updated`), then that
 * computer's own refusal (`still`), then the press under way, whatever the
 * reach says meanwhile; else a try said under way (`trying`, by the timing
 * rule, `useTrying`), or none yet (`connecting`): for a computer this page
 * held a connection to, only a try the person asked for, so the tries its
 * reach begins by itself never change its words; else as its reach said it,
 * a connected one with its system and host, and one whose connection went
 * away before its reach said why reconnecting.
 */
function standingOf(record: ComputerRecord, trying: ShownTry): Standing {
  const { computer, reach, behind, pressed, connection } = record;
  if (computer.off) return { kind: "off" };
  if (pressed && reach?.kind === "connected") return { kind: "updated", version: pressed.to };
  if (pressed?.stands.kind === "refused")
    return {
      kind: "still",
      version: pressed.stands.version,
      to: pressed.to,
      why: pressed.stands.why,
    };
  if (pressed) return { kind: "updating" };
  if (!reach || trying === "asked" || (trying && !connection)) return { kind: "connecting" };
  if (reach.kind === "connected") {
    if (connection?.state.kind === "away") return { kind: "reconnecting" };
    const platform = connection?.computer.platform;
    return {
      kind: "connected",
      ...(platform !== undefined ? { platform } : {}),
      host: new URL(computer.origin).hostname,
    };
  }
  if (reach.kind === "outdated" && behind) return { kind: "outdated", behind };
  // A phone's app getting that computer's page, or what is true once it looked.
  if (reach.kind === "outdated" && record.page)
    return "getting" in record.page
      ? { kind: "outdated", getting: true }
      : { kind: "outdated", ...(record.page.beside ? { beside: record.page.beside } : {}) };
  return reach;
}

/**
 * The one act its state asks for, so it does what its words say: Update
 * where a press can work there, or this computer is the older one; Pair
 * again where that computer no longer lets this one in, or another answers
 * at its address (a new link there replaces its row); Turn on where it is
 * off here; Try now where it is offered (`tryNow`); nothing where all is
 * well or a press runs. Only Matter's window (`link`) updates or turns on.
 */
function actOf(standing: Standing, link: boolean, tryNow: boolean): Act {
  const orTry: Act = tryNow ? "tryNow" : "none";
  switch (standing.kind) {
    case "outdated":
      return link &&
        (standing.behind?.older === "here" ||
          (standing.behind?.older === "there" && standing.behind.press.kind === "ready"))
        ? "update"
        : orTry;
    case "unpaired":
    case "another":
      return "pairAgain";
    case "off":
      return link ? "turnOn" : "none";
    case "unreachable":
      return orTry;
    case "connected":
    case "connecting":
    case "reconnecting":
    case "updating":
    case "updated":
    case "still":
      return "none";
  }
}

/** A computer on the page, as its card in Settings → Connections, home's line,
 * a window's line, a window that reads everywhere and the device's away
 * page all say it: no place decides again. `trying`: whether a try is said
 * under way now, which the drawing place reads by the timing rule
 * (`useTrying`) from the record's facts. */
export function present(record: ComputerRecord, asking: Asking, trying: ShownTry): Presented {
  const standing = standingOf(record, trying);
  const offline = !asking.online && offlineExplains(standing);
  const words = offline ? OFFLINE : standingWords(standing, record.computer.name, asking.adds);
  // Steady through its reach's own tries, Try now stays: pressed, it says
  // at once that it connects.
  const steady = record.connection !== undefined && trying !== "asked";
  const offered =
    record.tryNow !== undefined &&
    (!trying || steady) &&
    !offline &&
    triedAgain(record.reach) &&
    standing.kind !== "updating" &&
    standing.kind !== "still" &&
    !(standing.kind === "outdated" && standing.getting === true);
  const tryNow = offered ? record.tryNow : undefined;
  return {
    standing,
    words,
    line: lineOf(words),
    offline,
    shows:
      standing.kind !== "connected" &&
      standing.kind !== "updated" &&
      (standing.kind !== "connecting" || trying !== false),
    act: actOf(standing, asking.link, tryNow !== undefined),
    waits:
      standing.kind === "connecting" ||
      standing.kind === "reconnecting" ||
      (standing.kind === "outdated" && standing.getting === true),
    ...(tryNow ? { tryNow } : {}),
  };
}
