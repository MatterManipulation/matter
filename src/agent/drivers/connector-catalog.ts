import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { validPluginName } from "../../contract/integrations.ts";
import { EngineRefused } from "./engine.ts";

export interface GoogleEntry {
  /** The plugin's name in its marketplace, as `agy plugin install` takes it. */
  readonly id: string;
  readonly marketplace: "antigravity-plugins-official" | "antigravity-plugins-partners";
  readonly name: string;
  readonly description?: string;
  readonly icon?: string;
}

export interface ClaudeEntry {
  /** The connector's ID in Claude's directory. */
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: string;
  /** Its page in Claude's directory, where the person adds it. */
  readonly url: string;
  /** The service's public address, as `URL` writes it: a key to match an
   * account's own connectors by. Never fetch it or send it to a page. */
  readonly address?: string;
}

class PageUnread extends Data.TaggedError("PageUnread")<{ readonly cause: unknown }> {}

const KEPT_FOR = "15 minutes";
const READ_WITHIN = "15 seconds";

/** A public page's text, with no redirect, cookie or credential. `limit`
 * counts the bytes after decompression. */
const page = (url: string, limit: number) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, { signal, redirect: "error", credentials: "omit" });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`The page answered ${response.status}`);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw new Error("The page is too large");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, size).toString("utf8");
    },
    catch: (cause) => new PageUnread({ cause }),
  }).pipe(Effect.timeout(READ_WITHIN));

/** One list, shared by everyone who asks and read again by the first request
 * after it ages out. A failed read is shared by those waiting on it, then
 * forgotten. A page with no entry Matter can read has changed: it is refused,
 * never shown as an empty list. */
const catalog = <Entry>(options: {
  readonly title: string;
  readonly url: string;
  readonly limit: number;
  readonly read: (text: string) => readonly Entry[];
}): Effect.Effect<readonly Entry[], EngineRefused> =>
  page(options.url, options.limit).pipe(
    Effect.mapError(
      (cause) =>
        new EngineRefused({
          message: `Matter couldn't load ${options.title}. Check your connection, then refresh.`,
          cause,
        }),
    ),
    Effect.map(options.read),
    Effect.filterOrFail(
      (entries) => entries.length > 0,
      () =>
        new EngineRefused({
          message: `${options.title} changed, and this version of Matter can't read it.`,
        }),
    ),
    Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? KEPT_FOR : 0)),
    Effect.runSync,
  );

const GOOGLE_SECTION = "\n## Browse Marketplace plugins\n";
const GOOGLE_LINK =
  /^\[[^\]]*\]\(antigravity:\/\/customizations\/marketplaces\/(antigravity-plugins-(?:official|partners))\/plugins\/([A-Za-z0-9._-]+)(?: "[^"]*")?\)$/;
const GOOGLE_ICON =
  /^!\[[^\]]*\]\((https:\/\/www\.gstatic\.com\/(?:images\/branding\/productlogos|antigravity\/plugins-(?:official|partners))\/[\w./-]+\.(?:svg|png)(?:\?v=[0-9a-f]+)?)\)$/;

/** Each plugin is an optional image, then a heading, its publisher, its
 * category, its description and its link, one paragraph each. */
function googleEntries(text: string): readonly GoogleEntry[] {
  const section = text.split(GOOGLE_SECTION)[1]?.split("\n## ")[0] ?? "";
  const paragraphs = section.split(/\n{2,}/).map((paragraph) => paragraph.trim());
  return paragraphs.flatMap((heading, at) => {
    if (!heading.startsWith("### ")) return [];
    const [, , description, target] = paragraphs.slice(at + 1, at + 5);
    const [, marketplace, id] = GOOGLE_LINK.exec(target ?? "") ?? [];
    if (!marketplace || !id || !validPluginName(id)) return [];
    const icon = GOOGLE_ICON.exec(paragraphs[at - 1] ?? "")?.[1];
    return {
      id,
      marketplace: marketplace as GoogleEntry["marketplace"],
      name: heading.slice(4).trim(),
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
    };
  });
}

const CLAUDE_PUSH = "self.__next_f.push(";
const CLAUDE_OBJECT = '{"_id":';
const CLAUDE_PAGE =
  /^https:\/\/claude\.ai\/directory\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const CLAUDE_ICON =
  /^https:\/\/assets\.claude\.com\/[0-9a-f]{40}\.(?:svg|png|jpe?g|webp)\?w=128&fit=max&auto=format$/;

const readPush = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([Schema.Literal(1), Schema.String])),
);
/** A connector Claude reaches over the network. The page also lists plugins
 * and desktop extensions, which a Claude account can't add as connectors. */
const readRemote = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("remote"),
      title: Schema.NonEmptyString,
      oneLiner: Schema.NullOr(Schema.String),
      iconUrl: Schema.NullOr(Schema.String),
      serverUrl: Schema.NullOr(Schema.String),
      directoryUrl: Schema.String,
    }),
  ),
);

/** The text Next.js streams into the page, joined: an object may be cut
 * between two pushes. `<` is escaped inside one, so its script ends at the
 * first closing tag. */
const streamed = (html: string) =>
  html
    .split(CLAUDE_PUSH)
    .slice(1)
    .map((script) => readPush(script.slice(0, script.indexOf(")</script>"))))
    .map(Option.match({ onNone: () => "", onSome: ([, text]) => text }))
    .join("");

/** Every object that starts with an `_id`, as its own JSON. */
function* objects(text: string) {
  const token = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}]/g;
  let start = text.indexOf(CLAUDE_OBJECT);
  while (start >= 0) {
    token.lastIndex = start;
    let depth = 0;
    do {
      const found = token.exec(text)?.[0];
      if (!found) return;
      if (found === "{") depth++;
      else if (found === "}") depth--;
    } while (depth > 0);
    yield text.slice(start, token.lastIndex);
    start = text.indexOf(CLAUDE_OBJECT, token.lastIndex);
  }
}

function claudeEntries(html: string): readonly ClaudeEntry[] {
  // The page repeats its featured connectors.
  const entries = new Map<string, ClaudeEntry>();
  for (const json of objects(streamed(html))) {
    const entry = Option.getOrUndefined(readRemote(json));
    const id = CLAUDE_PAGE.exec(entry?.directoryUrl ?? "")?.[1];
    if (!entry || !id) continue;
    const { title, oneLiner, iconUrl, serverUrl, directoryUrl } = entry;
    const address = serverUrl ? URL.parse(serverUrl) : null;
    entries.set(id, {
      id,
      name: title,
      ...(oneLiner ? { description: oneLiner } : {}),
      ...(iconUrl && CLAUDE_ICON.test(iconUrl) ? { icon: iconUrl } : {}),
      url: directoryUrl,
      ...(address?.protocol === "https:" ? { address: address.href } : {}),
    });
  }
  return [...entries.values()];
}

/** The plugins Antigravity's public marketplace page lists. */
export const googleCatalog = catalog({
  title: "Google's plugin list",
  url: "https://antigravity.google/docs/marketplace.md",
  limit: 1024 * 1024,
  read: googleEntries,
});

/** The remote connectors Claude's public marketplace page lists. */
export const claudeCatalog = catalog({
  title: "Claude's connector list",
  url: "https://claude.com/marketplace/plugins",
  limit: 12 * 1024 * 1024,
  read: claudeEntries,
});
