import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type { DownloadItem } from "electron";
import type { QuarkIdentity } from "../contract/desk-web.ts";
import { quarkDataDir } from "../quark-host/data-folder.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { removeTree } from "../sdk/files.ts";
import { WEB_LIMITS, type WebDownload } from "../sdk/web.ts";
import { type Surface, tell } from "./web-surface.ts";

/** Where a surface's downloads are staged, in its quark's data folder. */
const WEB_DOWNLOADS = "web-downloads";
/** The name every download is staged under: what it is called is the quark's to choose. */
const STAGED_NAME = "download";
/** Downloads one installation has going at once; more are cancelled. */
const DOWNLOADS_AT_ONCE = 16;

class WebDownloadGone extends matterFailure<WebDownloadGone>()("WEB_DOWNLOAD_GONE", {
  message: "That download isn't going any more.",
}) {}

interface Going {
  readonly item: DownloadItem;
  readonly surface: Surface;
  readonly staging: string;
}

type Start = <A, E>(effect: Effect.Effect<A, E>) => void;
type All = Ref.Ref<ReadonlyMap<string, Going>>;

/** It ended: Matter forgets it, and what didn't complete goes from staging,
 * which nothing waits for. */
const ending = (going: All, start: Start, id: string, discard: boolean) =>
  Effect.gen(function* () {
    const found = yield* Ref.modify(going, (all) => {
      const rest = new Map(all);
      rest.delete(id);
      return [all.get(id), rest];
    });
    if (!found) return;
    if (found.item.getState() === "progressing") found.item.cancel();
    if (discard) start(Effect.ignore(removeTree(found.staging)));
  });

/** A download a surface's page started: staged, and told as it goes. One
 * past its installation's limit, or of no surface, is cancelled. */
const starting = (
  home: string,
  going: All,
  start: Start,
  item: DownloadItem,
  surface: Surface | undefined,
) =>
  Effect.gen(function* () {
    const theirs = [...(yield* Ref.get(going)).values()].filter(
      (each) =>
        surface && each.surface.run.identity.installation === surface.run.identity.installation,
    );
    if (!surface || theirs.length >= DOWNLOADS_AT_ONCE) return item.cancel();
    const id = randomUUID();
    const staging = join(quarkDataDir(home, surface.run.identity.id), WEB_DOWNLOADS, id);
    // The folder is there before the first byte is written.
    const made = yield* Effect.exit(Effect.try(() => mkdirSync(staging, { recursive: true })));
    if (made._tag === "Failure") return item.cancel();
    item.setSavePath(join(staging, STAGED_NAME));
    yield* Ref.update(going, (all) => new Map(all).set(id, { item, surface, staging }));
    const told = (state: WebDownload["state"]) =>
      tell(surface, { type: "download", download: recordOf(item, id, surface, staging, state) });
    item.on("updated", (_event, state) =>
      start(told(state === "interrupted" ? "interrupted" : "progressing")),
    );
    item.once("done", (_event, state) => {
      const ended =
        state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "interrupted";
      start(Effect.andThen(ending(going, start, id, ended !== "completed"), told(ended)));
    });
    yield* told("progressing");
  });

/** A download as its quark reads it. The page's suggested name is for the
 * quark to name the file by; Matter stages it under its own. */
const recordOf = (
  item: DownloadItem,
  id: string,
  surface: Surface,
  staging: string,
  state: WebDownload["state"],
): WebDownload => ({
  id,
  handle: surface.handle,
  name: item.getFilename().slice(0, 300),
  url: item.getURL().slice(0, WEB_LIMITS.urlChars),
  mime: item.getMimeType().slice(0, 200),
  received: item.getReceivedBytes(),
  total: item.getTotalBytes(),
  state,
  gesture: item.hasUserGesture(),
  ...(state === "completed" ? { path: join(staging, STAGED_NAME) } : {}),
});

/** The downloads surfaces' pages make, each staged in its quark's data folder
 * under `web-downloads/<id>/` whatever its page does meanwhile; its quark
 * places it, or cancels it. `run` starts work from Electron's callbacks. */
export const makeDownloads = (home: string, start: Start) =>
  Effect.map(Ref.make<ReadonlyMap<string, Going>>(new Map()), (going) => ({
    started: (item: DownloadItem, surface: Surface | undefined) =>
      starting(home, going, start, item, surface),
    cancel: Effect.fn("WebDownloads.cancel")(function* (identity: QuarkIdentity, id: string) {
      const found = (yield* Ref.get(going)).get(id);
      if (!found || found.surface.run.identity.installation !== identity.installation)
        return yield* new WebDownloadGone();
      found.item.cancel();
      return undefined;
    }),
    /** A surface closed: its downloads stop, and what they staged goes. */
    endOf: (surface: Surface) =>
      Effect.gen(function* () {
        for (const [id, each] of yield* Ref.get(going))
          if (each.surface === surface) yield* ending(going, start, id, true);
      }),
  }));

export type Downloads = Effect.Success<ReturnType<typeof makeDownloads>>;
