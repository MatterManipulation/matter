// Where Matter may reach another computer: only inside the person's own
// network, and Matter never suggests a public address. A pure rule, read at Add's parse
// and where every connection is made (`asked`, `src/contract/forwarded.ts`),
// with the cases the phone's shells read too (`phone/network-cases.json`).

/** An IPv4 address's four numbers, or none where `text` isn't one written
 * plainly: four decimals of 0 to 255, none with a leading zero. */
function ipv4(text: string): readonly number[] | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) return undefined;
  const numbers = parts.map((part) =>
    /^(0|[1-9][0-9]{0,2})$/.test(part) ? Number(part) : Number.NaN,
  );
  return numbers.every((each) => each <= 255) ? numbers : undefined;
}

/** An IPv6 address's eight words, or none where `text` isn't one: one `::`
 * at most, an IPv4 address in its last two words allowed. One with a zone
 * (`%en0`) is a link's own, never the person's network. */
function ipv6(text: string): readonly number[] | undefined {
  if (!text.includes(":") || text.includes("%")) return undefined;
  let written = text;
  const last = written.slice(written.lastIndexOf(":") + 1);
  if (last.includes(".")) {
    const four = ipv4(last);
    if (!four) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = four;
    written = `${written.slice(0, written.length - last.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = written.split("::");
  if (halves.length > 2) return undefined;
  const words = (half: string | undefined) => (half ? half.split(":") : []);
  const [head, tail] = [words(halves[0]), words(halves[1])];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const all = [...head, ...Array<string>(halves.length === 1 ? 0 : missing).fill("0"), ...tail];
  if (!all.every((word) => /^[0-9a-f]{1,4}$/i.test(word))) return undefined;
  return all.map((word) => Number.parseInt(word, 16));
}

/** Whether IPv4 address `numbers` is Tailscale's (100.64.0.0/10). */
const tailscaleIpv4 = ([a, b = 0]: readonly number[]) => a === 100 && b >= 64 && b < 128;
/** Whether IPv4 address `numbers` is this computer's loopback (127.0.0.0/8). */
const loopbackIpv4 = ([a]: readonly number[]) => a === 127;

/** IPv4 address `text`'s numbers, an IPv4-mapped IPv6 address read as its
 * IPv4; or `text`'s eight IPv6 words; or none where it is no address. */
function addressOf(
  text: string,
): { readonly v4: readonly number[] } | { readonly v6: readonly number[] } | undefined {
  const four = ipv4(text);
  if (four) return { v4: four };
  const words = ipv6(text);
  if (!words) return undefined;
  const [, , , , , w5, w6 = 0, w7 = 0] = words;
  if (words.slice(0, 5).every((word) => word === 0) && w5 === 0xffff)
    return { v4: [w6 >> 8, w6 & 0xff, w7 >> 8, w7 & 0xff] };
  return { v6: words };
}

/** Whether `text` is an address of Tailscale's: 100.64.0.0/10 or fd7a:115c:a1e0::/48. */
function tailscaleAddress(text: string): boolean {
  const address = addressOf(text);
  if (!address) return false;
  if ("v4" in address) return tailscaleIpv4(address.v4);
  const [w0, w1, w2] = address.v6;
  return w0 === 0xfd7a && w1 === 0x115c && w2 === 0xa1e0;
}

/** Whether `text` is this computer's loopback address: 127.0.0.0/8 or ::1. */
function loopbackAddress(text: string): boolean {
  const address = addressOf(text);
  if (!address) return false;
  if ("v4" in address) return loopbackIpv4(address.v4);
  return address.v6.slice(0, 7).every((word) => word === 0) && address.v6[7] === 1;
}

/** A name only Tailscale answers for: one under `ts.net`, by whole labels. */
const tailnetName = (host: string) => /^([a-z0-9-]+\.)+ts\.net$/i.test(host);

/** `host` as the rule reads it: an IPv6 address out of its brackets. A name
 * is read as written: one ending in a dot is no name Matter makes a link
 * for, so outside. */
const plain = (host: string) => /^\[(.*)\]$/.exec(host)?.[1] ?? host;

/** Whether `host` is this computer by its text alone: `localhost`, or a
 * loopback address (127.0.0.0/8, ::1). */
export const loopbackHost = (host: string): boolean => {
  const read = plain(host);
  return read.toLowerCase() === "localhost" || loopbackAddress(read);
};

/**
 * What `host` is by its text alone: inside (an address literal of
 * loopback's or Tailscale's), a name whose standing is what it resolves to
 * (`localhost`, inside only where it resolves to loopback alone, and a name
 * under `ts.net`, only where it resolves to Tailscale's alone), or outside
 * (any other name, a domain that would resolve inside included, or another
 * address). Read before anything is asked of it: a name outside never
 * reaches a lookup.
 */
export function hostKind(host: string): "inside" | "loopbackName" | "tailnetName" | "outside" {
  const read = plain(host);
  if (read.toLowerCase() === "localhost") return "loopbackName";
  if (addressOf(read))
    return tailscaleAddress(read) || loopbackAddress(read) ? "inside" : "outside";
  return tailnetName(read) ? "tailnetName" : "outside";
}

/**
 * Where `host`, which resolves to `addresses` (none for an address written
 * out), stands with the person's own network, the one rule of where Matter
 * may reach another computer. Inside: a loopback host (127.0.0.0/8, ::1,
 * and `localhost` where it resolves to those alone), an address literal of
 * Tailscale's (100.64.0.0/10, fd7a:115c:a1e0::/48), or a name under `ts.net` that resolves to
 * Tailscale's addresses alone. Not known: a name under `ts.net` that
 * resolves to no address (Tailscale off, say), which is not reachable, never
 * outside. Outside, and never asked: any other name, a literal outside, and
 * a `ts.net` name with an address outside, such as a Funnel's public
 * ingress. An IPv4-mapped IPv6 address is read as its IPv4. Nobody but
 * Tailscale answers for `ts.net`, so such a name can't resolve inside for
 * this and outside for the request.
 */
export function hostStanding(
  host: string,
  addresses: readonly string[],
): "inside" | "outside" | "unknown" {
  const kind = hostKind(host);
  // Named as loopback: inside by its name, so long as all it resolves to is.
  if (kind === "loopbackName") return addresses.every(loopbackAddress) ? "inside" : "outside";
  if (kind !== "tailnetName") return kind;
  if (addresses.length === 0) return "unknown";
  return addresses.every(tailscaleAddress) ? "inside" : "outside";
}
