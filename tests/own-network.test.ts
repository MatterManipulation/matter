// The one rule of where Matter may reach another computer: a loopback host,
// an address literal of Tailscale's or loopback, or a name under `ts.net`
// that resolves to Tailscale's addresses alone; a `ts.net` name that answers
// no address isn't known to be outside. Its cases are the ones the phone's
// shells read too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { hostStanding } from "../src/contract/own-network.ts";

interface Case {
  readonly host: string;
  readonly addresses: readonly string[];
  readonly inside: boolean | "unknown";
}

const cases = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "phone", "network-cases.json"), "utf8"),
) as readonly Case[];

/** The rule's answer in the file's words. */
const said = { inside: true, outside: false, unknown: "unknown" } as const;

test.each(cases.map((each) => [JSON.stringify(each), each] as const))(
  "inside, outside or not known of the person's own network: %s",
  (_name, { host, addresses, inside }) => {
    expect(said[hostStanding(host, addresses)]).toBe(inside);
  },
);
