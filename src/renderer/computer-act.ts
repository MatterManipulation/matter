import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { type Problem, problemOf } from "../sdk/errors.ts";
import type { Presented } from "./computer-presentation.ts";
import type { SettingsTarget } from "./SettingsView.tsx";
import type { ComputerRecord } from "./shell/computers.ts";
import { connectionsAtom, deviceAtom } from "./shell/registry.tsx";
import { openSettingsAtom, SHOWN_NOW } from "./shell/settings.ts";

/** One press that puts a computer right, as home and its windows offer it. */
export interface ComputerAct {
  readonly label: string;
  /** Whether it takes the person elsewhere: Settings, or the app's pairing. */
  readonly leaves: boolean;
  /** Does it, telling `failed` why it couldn't. */
  press(failed: (problem: Problem) => void): void;
}

/** What puts `record`'s computer right (`Presented.act`) from outside
 * Settings → Connections: none where nothing is wrong, or where this device
 * can't do it. */
export function useComputerAct(
  record: ComputerRecord | undefined,
  act: Presented["act"] | undefined,
): ComputerAct | undefined {
  const roster = useAtomValue(deviceAtom)?.computers;
  const here = useAtomValue(connectionsAtom).here;
  const openSettings = useAtomSet(openSettingsAtom);
  if (!record) return undefined;
  const { id } = record.computer;
  const settings = (label: string, target: SettingsTarget): ComputerAct => ({
    label,
    leaves: true,
    press: () => openSettings({ target, on: here ? { computer: here.computer.id } : SHOWN_NOW }),
  });
  if (act === "turnOn" && roster?.kind === "link")
    return {
      label: "Turn on",
      leaves: false,
      press: (failed) =>
        void roster.turn(id, true).catch((cause: unknown) => failed(problemOf(cause))),
    };
  if (act === "pairAgain" && roster?.kind === "pairing")
    return {
      label: "Pair again",
      leaves: true,
      press: (failed) => void roster.pair().catch((cause: unknown) => failed(problemOf(cause))),
    };
  if (act === "pairAgain" && roster?.kind === "link")
    return settings("Pair again", { page: "connections", pairAgain: id });
  if (act === "update" && record.behind?.older === "here")
    return settings("Update this computer", { page: "about", setting: "version" });
  if (
    act === "update" &&
    roster?.kind === "link" &&
    record.behind?.older === "there" &&
    record.behind.press.kind === "ready"
  )
    // Connections reads it again as it is now, and asks before it updates.
    return settings("Update", { page: "connections" });
  return undefined;
}
