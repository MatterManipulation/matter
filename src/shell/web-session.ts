import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { type DownloadItem, type Session, session, type WebContents } from "electron";
import type { Downloads } from "./web-downloads.ts";
import { openApp, type World } from "./web-guard.ts";
import { allPermitted, permissionVerdict, siteOf } from "./web-rules.ts";

/** A profile's session, set up once: what its pages may use, and where
 * their downloads go. Devices, screen capture and client certificates
 * never; the rest as the surface's quark answers. These handlers stay for
 * Matter's process: Electron gives no way to remove a partition's. */
function surfaceSession(
  world: World,
  own: Session,
  download: (item: DownloadItem, contents: WebContents) => void,
) {
  const surfaceOf = (contents: WebContents | null) =>
    contents ? world.now(Ref.get(world.contents)).get(contents.id) : undefined;
  own.setPermissionRequestHandler((contents, permission, allow, details) => {
    const surface = surfaceOf(contents);
    if (!surface) return allow(false);
    if (permission === "openExternal") {
      allow(false);
      const external = (details as { externalURL?: string }).externalURL;
      if (external) world.start(openApp(world, surface, contents, external));
      return;
    }
    const verdict = permissionVerdict(
      permission,
      (details as { mediaTypes?: string[] }).mediaTypes ?? [],
    );
    const site = siteOf(details.requestingUrl ?? "");
    if (verdict === "deny" || !site) return allow(false);
    if (allPermitted(world.now(Ref.get(surface.state)).permitted, verdict.ask, site))
      return allow(true);
    // One answer for every part it asked: all of them, or none.
    world.start(
      world.asks.ask(
        surface,
        contents.id,
        { kind: "permission", permissions: verdict.ask, site },
        (answer) => allow(answer?.kind === "permission" && answer.allow),
      ),
    );
  });
  own.setPermissionCheckHandler((contents, permission, origin) => {
    const surface = surfaceOf(contents);
    const verdict = permissionVerdict(permission);
    const site = siteOf(origin);
    return (
      !!surface &&
      verdict !== "deny" &&
      !!site &&
      allPermitted(world.now(Ref.get(surface.state)).permitted, verdict.ask, site)
    );
  });
  own.setDevicePermissionHandler(() => false);
  own.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  own.on("select-hid-device", (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  own.on("select-serial-port", (event, _ports, _contents, callback) => {
    event.preventDefault();
    callback("");
  });
  own.on("select-usb-device", (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  own.on("will-download", (_event, item, contents) => download(item, contents));
}

/** Each profile's session, set up once for Matter's process, its downloads
 * going to `downloads`. */
export const sessionsFor = (world: World, downloads: Downloads) =>
  Effect.map(
    Ref.make<ReadonlySet<string>>(new Set()),
    (sessions) => (partition: string) =>
      Effect.gen(function* () {
        const own = session.fromPartition(partition);
        if ((yield* Ref.get(sessions)).has(partition)) return own;
        yield* Ref.update(sessions, (all) => new Set([...all, partition]));
        surfaceSession(world, own, (item, contents) =>
          world.start(
            Effect.flatMap(Ref.get(world.contents), (all) =>
              downloads.started(item, all.get(contents.id)),
            ),
          ),
        );
        return own;
      }),
  );
