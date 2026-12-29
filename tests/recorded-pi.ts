import type { PiRecord } from "../src/agent/drivers/pi-rpc.ts";
import { inJson, type Item as ReplayItem, recordingIn, replayed } from "./engine-replay.ts";
import { withoutTime } from "./sent-time.ts";

/** One line of a recording (`tests/fixtures/pi/record.ts`). */
export type Item = ReplayItem<PiRecord>;

/** A recording's lines, for a test that changes one. */
export const recording = recordingIn<PiRecord>("pi");

/** A recording's opening, through Pi's answer to the session's last read of
 * its start (its second `get_commands`: the gate's check, then what it offers),
 * for a scene of the test's own that Pi's recordings don't hold. */
export const opening = (name: string): Item[] => {
  const items = recording(name);
  const reads = items.flatMap((item, at) =>
    "in" in item && item.in.type === "get_commands" ? [at] : [],
  );
  return items.slice(0, (reads[1] ?? items.length) + 2);
};

/** What a recording's placeholders stand for here: `<root>` is the test's folder. */
export interface Places {
  readonly root: string;
}

/** Every session file a recording's Pi names, its placeholders filled. */
export function sessionFiles(name: string, places: Places): string[] {
  const text = JSON.stringify(recording(name)).replaceAll("<root>", places.root);
  return [
    ...new Set([...text.matchAll(/"sessionFile":"([^"]+)"/g)].map((match) => match[1] ?? "")),
  ];
}

/** Pi, replayed (`replayed`): the driver makes the ID of each command it
 * writes, and a dialog's answer names the dialog's own, compared with it. */
export const recordedPi = (names: readonly (string | Item[])[], places: Places) =>
  replayed<PiRecord>(names, {
    name: "Pi",
    recording,
    fill: (text, { args }) => {
      const gate = args.includes("--extension")
        ? args[args.lastIndexOf("--extension") + 1]
        : undefined;
      return text
        .replaceAll("<root>", inJson(places.root))
        .replaceAll("<gate>", inJson(gate ?? "<no gate>"));
    },
    ownsId: (line) => line.type !== "extension_ui_response",
    asRecorded: (line) =>
      typeof line.message === "string" ? { ...line, message: withoutTime(line.message) } : line,
  });
