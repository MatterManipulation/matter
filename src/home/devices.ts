import { isIP } from "node:net";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { text } from "./file.ts";
import { Home } from "./home.ts";
import { HomeFiles, opened } from "./home-files.ts";

const FILE = "devices.json";

/** An origin as a browser sends it: a scheme, a host and a port, nothing more. */
const isOrigin = (value: string) => {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
};

/** An address a device came from as the record keeps it: an IP address of
 * at most 45 characters, an IPv6 one with a short zone included. */
export const isDeviceAddress = (address: string): boolean =>
  address.length <= 45 && isIP(address) !== 0;

/** A computer's ID as a device's record keeps it. */
const computerIdSchema = Schema.String.check(Schema.isUUID());
/** Whether `said` is a computer's ID: another computer's Matter says its
 * own as it pairs. */
export const isComputerId = Schema.is(computerIdSchema);

/** One device the person paired: what tells it apart, its name (its
 * browser's as it paired, or the person's since), when it paired, when a
 * page of it was first let in on the last day one was (none until one is),
 * the address it last came from as Tailscale said it (none when nothing
 * said it), the ID another computer's Matter said it has as it paired (none
 * for a phone or browser), the origin it paired
 * at, and the SHA-256 of its token, in hex. The token itself is kept
 * nowhere: reading this file lets nobody in. The ID is self-said, as the
 * name is: it groups a computer's rows on a page, and an add-back from that
 * device's session adds only a computer that says it; it lets nothing in. */
export const deviceRecordSchema = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  name: text(80),
  paired: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  used: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  from: Schema.optional(Schema.String.check(Schema.makeFilter(isDeviceAddress))),
  computer: Schema.optional(computerIdSchema),
  origin: Schema.String.check(Schema.isMaxCodePoints(2048), Schema.makeFilter(isOrigin)),
  tokenHash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type DeviceRecord = typeof deviceRecordSchema.Type;
const formatSchema = Schema.Struct({ devices: Schema.Array(deviceRecordSchema) });

/** `devices.json` couldn't be read as Matter started: no device is let in or
 * paired, and none is saved over it. */
export class DevicesUnreadable extends matterFailure<DevicesUnreadable>()("DEVICES_UNREADABLE", {
  fields: { home: Schema.String },
  message: "Matter can't read the list of devices you paired, so none can connect.",
  guidance: "Quit Matter, delete devices.json from Matter's folder, then pair your devices again.",
  agentGuidance: ({ home }) =>
    `devices.json, in ${home}, can only be edited or restored with Matter stopped: tell the person.`,
}) {}

/** The devices the home holds, as Matter opens: a missing file is none, and
 * one that can't be read is none, with the refusal every pairing meets. */
export const openDevices = Effect.flatMap(Home, ({ path }) =>
  opened(FILE, formatSchema, { devices: [] }, () => new DevicesUnreadable({ home: path })),
);

/** Writes the devices whole, in the file's lane: made 0600, as every new file of the home. */
export const writeDevices = (devices: readonly DeviceRecord[]) =>
  HomeFiles.use((files) => files.write(FILE, formatSchema, { devices }));
