import { createHash } from "node:crypto";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type { ConnectorList, IntegrationEngine } from "../contract/integrations.ts";
import { rasterType } from "../sdk/images.ts";

type ArtworkSource = IntegrationEngine | "codex-plugins";
class IconUnavailable extends Data.TaggedError("IconUnavailable") {}

// No redirects, cookies or agent credentials. Even a directory thumbnail
// without a Content-Length must fit in one small reply.
const image = (url: string) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, { signal, redirect: "error", credentials: "omit" });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return null;
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 256 * 1024) return null;
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, size);
      const type =
        rasterType(bytes) ??
        ((url.startsWith("https://files.openai.com/") ||
          url.startsWith("https://assets.claude.com/") ||
          url.startsWith("https://www.gstatic.com/")) &&
        response.headers.get("content-type")?.split(";")[0] === "image/svg+xml"
          ? "image/svg+xml"
          : undefined);
      return type ? `data:${type};base64,${bytes.toString("base64")}` : null;
    },
    catch: () => new IconUnavailable(),
  }).pipe(
    Effect.timeout("8 seconds"),
    Effect.orElseSucceed(() => null),
  );

const codexKey = (id: string) =>
  createHash("sha256").update("codex").update(id).digest("base64url");

/** Keep the latest directory's signed links on the computer that read them.
 * A page can ask for one of those images, never supply a URL to fetch.
 * `renew` answers fresh links for these Codex apps, by ID. */
export function connectorIcons<E, R>(
  renew: (ids: readonly string[]) => Effect.Effect<Readonly<Record<string, string>>, E, R>,
) {
  const sources = new Map<ArtworkSource, Map<string, string>>();
  const downloads = Semaphore.makeUnsafe(4);
  // The installed-only check after setup must not drop the same account's
  // directory artwork. A new directory or a different account replaces it.
  const directories = new Map<
    ArtworkSource,
    { account: string | undefined; urls: Map<string, string> }
  >();
  /** The apps of Codex's directory by key, while one may still have a logo. */
  let apps = new Map<string, string>();

  // Rows come into view together and each asks for its own logo. They share
  // one request of Codex, and what arrives during it shares the next.
  const wanted = new Map<string, Deferred.Deferred<string | undefined>>();
  const renewing = Semaphore.makeUnsafe(1);
  const renewed = Effect.fn("ConnectorIcons.renewed")(function* (id: string) {
    const answer = wanted.get(id) ?? Deferred.makeUnsafe<string | undefined>();
    wanted.set(id, answer);
    yield* renewing.withPermits(1)(
      Effect.gen(function* () {
        if (yield* Deferred.isDone(answer)) return;
        yield* Effect.sleep("30 millis");
        const batch = [...wanted].slice(0, 100);
        for (const [each] of batch) wanted.delete(each);
        const links = yield* renew(batch.map(([each]) => each)).pipe(
          Effect.orElseSucceed((): Readonly<Record<string, string>> => ({})),
        );
        for (const [each, waiting] of batch) yield* Deferred.succeed(waiting, links[each]);
        // A row that leaves the screen must not take the others' logos with it.
      }).pipe(Effect.uninterruptible),
    );
    return yield* Deferred.await(answer);
  });

  const linked = (key: string) => {
    for (const urls of [...sources.values(), ...[...directories.values()].map(({ urls }) => urls)])
      if (urls.has(key)) return urls.get(key);
  };
  return {
    list(engine: ArtworkSource, list: ConnectorList): ConnectorList {
      if (
        directories.get(engine)?.account !== (list.account ?? list.accountEmail) ||
        list.signedOut ||
        list.missing
      ) {
        directories.delete(engine);
        if (engine === "codex") apps = new Map();
      }
      if (list.items.some((item) => item.state === "available"))
        directories.set(engine, { account: list.account ?? list.accountEmail, urls: new Map() });
      const directory = directories.get(engine);
      const urls = new Map<string, string>();
      const items = list.items.map(({ icon, ...item }) => {
        if (!icon) return item;
        if (engine === "antigravity" && icon.startsWith("data:image/")) return { ...item, icon };
        // A refresh on a second device can renew the signed link. Keep
        // the key for that Codex app stable across those renewals.
        const key =
          engine === "codex"
            ? codexKey(item.id)
            : createHash("sha256")
                .update(engine)
                .update(engine === "codex-plugins" ? `${item.id}@${item.marketplace}` : icon)
                .digest("base64url");
        if (item.state === "available" && directory) directory.urls.set(key, icon);
        else urls.set(key, icon);
        return { ...item, icon: key };
      });
      sources.set(engine, urls);
      return { ...list, items };
    },
    /** Codex's directory, read now or kept from before. Every app gets a key:
     * one whose link is missing or expired is asked for as its row is seen. */
    codexDirectory(list: ConnectorList): ConnectorList {
      const urls = new Map<string, string>();
      apps = new Map();
      const items = list.items.map(({ icon, ...item }) => {
        const key = codexKey(item.id);
        apps.set(key, item.id);
        if (icon) urls.set(key, icon);
        return { ...item, icon: key };
      });
      directories.set("codex", { account: list.account ?? list.accountEmail, urls });
      return { ...list, items };
    },
    read: Effect.fn("ConnectorIcons.read")(function* (key: string) {
      const url = linked(key);
      const found = url ? yield* downloads.withPermits(1)(image(url)) : null;
      const id = apps.get(key);
      if (found || !id) return found;
      const link = yield* renewed(id);
      const fresh = link ? yield* downloads.withPermits(1)(image(link)) : null;
      if (link) directories.get("codex")?.urls.set(key, link);
      // No link, or one whose image can't be shown: asking again won't help.
      if (!fresh) apps.delete(key);
      return fresh;
    }),
  };
}
