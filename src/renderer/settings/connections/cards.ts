import type { PairedDevice } from "../../../sdk/devices.ts";
import type { ComputerRecord } from "../../shell/computers.ts";

/**
 * One computer on Settings → Connections, by the ID it says it has: added
 * on this device's roster (`record`), let in to the computer Settings is at
 * (`devices`: each of its pairings there, two where it was added again
 * before the first was unpaired), or both. The ID is self-said, as a
 * device's name is: it only groups rows.
 */
export interface ComputerEntry {
  readonly id: string;
  readonly record?: ComputerRecord;
  readonly devices: readonly PairedDevice[];
}

/** The page's two lists: every computer, those added here first in the
 * roster's order, then those only let in, in pairing order; and every
 * device that isn't a computer, a phone or a browser. */
export interface Joined {
  readonly computers: readonly ComputerEntry[];
  readonly phones: readonly PairedDevice[];
}

export function joined(
  records: readonly ComputerRecord[],
  devices: readonly PairedDevice[],
): Joined {
  const of = (id: string) => devices.filter((device) => device.computer === id);
  const added = new Set(records.map((record) => record.computer.id));
  const letIn = [
    ...new Set(devices.flatMap(({ computer }) => (computer === undefined ? [] : [computer]))),
  ].filter((id) => !added.has(id));
  return {
    computers: [
      ...records.map((record) => ({
        id: record.computer.id,
        record,
        devices: of(record.computer.id),
      })),
      ...letIn.map((id) => ({ id, devices: of(id) })),
    ],
    phones: devices.filter((device) => device.computer === undefined),
  };
}

/** The pairing of a computer let in that the page speaks for: the one used
 * last, or paired last when none was used. */
export const latest = (devices: readonly PairedDevice[]): PairedDevice | undefined =>
  devices.reduce<PairedDevice | undefined>(
    (best, each) =>
      best === undefined || (each.used ?? each.paired) > (best.used ?? best.paired) ? each : best,
    undefined,
  );

/** A computer's icon's letters: the first of its name's first two words, or
 * its first two letters where it is one word ("Studio" → "ST"). */
export const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const letters =
    words.length > 1
      ? [...(words[0] ?? "")].slice(0, 1).concat([...(words[1] ?? "")].slice(0, 1))
      : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toLocaleUpperCase();
};

/** How far round the colour wheel from the theme's accent a computer's icon
 * is, in degrees: the same for its ID wherever it is drawn. */
export const turnOf = (id: string): number => {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return (hash % 12) * 30;
};
