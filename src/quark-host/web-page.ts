import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { get as getHttp, type IncomingMessage } from "node:http";
import { get as getHttps } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CHECK_LIMITS } from "../home/schedules.ts";
import { matterFailure } from "../sdk/coded-error.ts";

const PAGE_LIMITS = { bytes: 3 * 1024 * 1024, ms: 20_000, hops: 3 } as const;

/** Addresses no page is read from: this computer's, its networks' and every
 * other that isn't public, IPv6's that carry an IPv4 one (6to4, Teredo) too. */
const INSIDE = new BlockList();
const V4 =
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3";
for (const each of `${V4} 2001::/32 2002::/16`.split(" ")) {
  const [network = "", bits] = each.split("/");
  INSIDE.addSubnet(network, Number(bits), isIP(network) === 4 ? "ipv4" : "ipv6");
}
/** IPv6's public addresses are 2000::/3 alone. */
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
export const isPublic = (address: string) =>
  isIP(address) === 4
    ? !INSIDE.check(address, "ipv4")
    : PUBLIC_V6.check(address, "ipv6") && !INSIDE.check(address, "ipv6");

/** `name` as the address of a page, where it is one written whole: as it is
 * asked for, which is how the card shows it, so no letter passes for another. */
export function pageAddress(name: string): URL | undefined {
  if (!/^https?:\/\//i.test(name) || !URL.canParse(name)) return undefined;
  const url = new URL(name);
  url.hash = "";
  return url.username || url.password ? undefined : url;
}

class PageUnread extends matterFailure<PageUnread>()("PAGE_UNREAD", {
  fields: { problem: Schema.String },
  unsent: ["problem"],
  message: "The page couldn't be read.",
  agentGuidance: ({ problem }) => problem,
}) {}
export const unread = (problem: string) => new PageUnread({ problem });

/** The name's addresses, asked as the connection is made and the ones it is
 * made to: a name that answers another address later is refused then. */
const publicLookup: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }).then(
    (found: LookupAddress[]) => {
      const [first] = found;
      if (!first || !found.every(({ address }) => isPublic(address)))
        done(unread(`${host} isn't a public address: a check reads public pages alone.`), "");
      else if (options.all) done(null, found);
      else done(null, first.address, first.family);
    },
    (error) => done(error, ""),
  );
};

const answerOf = (url: URL, signal: AbortSignal) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // An address written as one is never looked up.
    if (isIP(host) && !isPublic(host))
      return reject(unread(`${host} isn't a public address: a check reads public pages alone.`));
    (url.protocol === "https:" ? getHttps : getHttp)(
      url,
      {
        signal,
        lookup: publicLookup,
        agent: false,
        headers: {
          "user-agent": "Matter",
          accept: "text/*,*/*;q=0.5",
          "accept-encoding": "identity",
        },
      },
      resolve,
    ).on("error", reject);
  });

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const HIDDEN = /^(script|style|noscript|template|svg|title)$/;
const BLOCK = /^\/?(p|div|li|tr|h[1-6]|br|section|article|td|th|dt|dd|option|button|time)$/;
/** A page's words, a line a block, without what its scripts would add. Walked
 * once, tag by tag: a page made to be slow to read holds Matter up no longer. */
export function wordsOf(html: string) {
  const [start = "", ...tags] = html.split("<");
  let words = start;
  /** The tag that ends what isn't shown, or a comment's own end. */
  let until = "";
  for (const tag of tags) {
    const name = /^(!--|\/?[a-z][a-z\d]*)/i.exec(tag)?.[0].toLowerCase() ?? "";
    const end = name === "!--" || until === "-->" ? tag.indexOf("-->") + 2 : tag.indexOf(">");
    if (until ? (until === "-->" ? end < 2 : name !== until) : name === "!--" && end < 2) {
      until ||= "-->";
      continue;
    }
    until = HIDDEN.test(name) && tag[end - 1] !== "/" ? `/${name}` : "";
    if (!until) words += (BLOCK.test(name) ? "\0" : "") + tag.slice(end + 1);
  }
  return words
    .replace(/\s+/g, " ")
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{1,8}));/gi, (whole, ten, hex, name) =>
      name
        ? (NAMED[name as keyof typeof NAMED] ?? whole)
        : String.fromCodePoint(Math.min(Number.parseInt(ten ?? hex, ten ? 10 : 16), 0x10ffff)),
    )
    .split("\0")
    .flatMap((line) => line.trim() || [])
    .join("\n");
}

/** The charset its header names; a name no one knows is told without it. */
function decoderOf(header: string): TextDecoder {
  try {
    return new TextDecoder(/charset="?([\w-]+)/i.exec(header)?.[1]);
  } catch {
    throw unread("It is in a charset Matter doesn't know.");
  }
}

/** Where `url` leads, if that is the same site, as the person approved it: its
 * host and port, or its https where it was plain http. What it says of any
 * other place is an address alone, never the site's own words. */
function onwards(url: URL, location: string): URL {
  const to = new URL(location, url);
  const page = pageAddress(to.href);
  const safer = url.port ? url.origin : `https://${url.hostname}`;
  if (page && (page.origin === url.origin || page.origin === safer)) return page;
  const where = (page?.href ?? `${to.protocol}//${to.host}`).slice(0, CHECK_LIMITS.page);
  throw unread(`It leads to ${where}: if that is the page meant, name it in uses instead.`);
}

const read = async (from: URL, signal: AbortSignal): Promise<Record<string, string>> => {
  let url = from;
  for (let hop = 0; ; hop++) {
    const answer = await answerOf(url, signal);
    const status = answer.statusCode ?? 0;
    if (status >= 300 && status < 400 && answer.headers.location) {
      answer.destroy();
      if (hop === PAGE_LIMITS.hops) throw unread("It leads on and on.");
      url = onwards(url, answer.headers.location);
      continue;
    }
    if (status !== 200) throw unread(`The site answered ${status}.`);
    const header = answer.headers["content-type"] ?? "";
    const [type = "of no type"] = /^[\w.+-]{1,60}\/[\w.+-]{1,60}(?=\s*(;|$))/.exec(header) ?? [];
    if (!/text|json|xml/i.test(type)) throw unread(`It is ${type}, not text.`);
    if (!/^(identity)?$/i.test(answer.headers["content-encoding"] ?? ""))
      throw unread("It came compressed, which Matter didn't ask for.");
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const part of answer as AsyncIterable<Buffer>) {
      bytes += part.length;
      if (bytes > PAGE_LIMITS.bytes) throw unread("It is over 3 MB.");
      parts.push(part);
    }
    const source = decoderOf(header)
      .decode(Buffer.concat(parts))
      // Each would be six characters on its way to the script.
      .replace(/(?![\t\n\r])\p{Cc}/gu, " ");
    if (!/html/i.test(type)) return { text: source, source };
    const text = wordsOf(source);
    if (!text) throw unread("It shows no words until its scripts run, which a check never does.");
    return { text, source };
  }
};

/** Why a connection failed, by its code: the rest may be the site's own words. */
const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : "no answer";

/** GETs `url` with nothing of the person's: no cookies, no sign-in. */
export const readPage = (url: URL) =>
  Effect.tryPromise({
    try: (signal) => read(url, AbortSignal.any([signal, AbortSignal.timeout(PAGE_LIMITS.ms)])),
    catch: (error) =>
      error instanceof PageUnread ? error : unread(`${url.host} didn't answer: ${codeOf(error)}.`),
  });
