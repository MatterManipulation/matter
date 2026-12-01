// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/desktop/src/preview/LoopbackTunnel.ts
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { type ProxyConfig, session, type WebContents, type WebPreferences } from "electron";
import { loopbackPartition, loopbackUrl, partitionComputer, specified } from "../sdk/loopback.ts";
import { surfacePreferences } from "./web-rules.ts";

/** Where a view's session sends what isn't loopback: everywhere `*` bypasses
 * the proxy, and `<-loopback>` takes loopback back out of that bypass, with
 * link-local, which the CIDRs return to it. The last matching rule wins, and
 * a fixed proxy has no direct retry. */
const BYPASS = "*,<-loopback>,169.254.0.0/16,fe80::/10";
/** A session no view shows: its proxy is a port nothing can listen at. */
const NOWHERE = {
  mode: "fixed_servers",
  proxyRules: "http://127.0.0.1:0",
  proxyBypassRules: "<-loopback>",
} as const satisfies ProxyConfig;

/** Electron's `login` as a guest hears it. */
type Login = (
  event: Electron.Event,
  details: Electron.AuthenticationResponseDetails,
  authInfo: Electron.AuthInfo,
  callback: (username?: string, password?: string) => void,
) => void;

/**
 * The views in Matter's window of other computers' `localhost`: one session
 * per computer, in memory and apart from every profile and Matter's page,
 * which sends what is written as loopback through the server's listener while
 * the server says a view of it shows (`route`), and nothing at all while none
 * does; every other address goes from this computer, as any page's would. Its
 * pages run sandboxed as a web surface's, take a document top-level only at an
 * address written as loopback, whoever starts it, and get no permission, popup
 * or download. The listener's
 * credential is answered only to that listener's own sign-in ask, from a guest
 * of those sessions; every other sign-in is left as it was.
 */
export class LoopbackViews extends Context.Service<
  LoopbackViews,
  {
    readonly route: (input: {
      readonly computer: string;
      readonly port: number | null;
    }) => Effect.Effect<void>;
    /** Whether Matter's window may attach this `<webview>` as a view: only
     * one of a routed computer's session that loads an address written as
     * loopback, with a web surface's preferences whatever it asked for. */
    readonly admit: (preferences: WebPreferences, params: Record<string, string>) => boolean;
    /** Matter's window: each guest of a view's session is guarded as one. */
    readonly embed: (contents: WebContents) => void;
  }
>()("@matter/LoopbackViews") {
  static readonly layer = (secret: Redacted.Redacted<string>) =>
    Layer.sync(LoopbackViews, () => {
      /** The listener each routed computer's views go through, by its ID. */
      const routes = new Map<string, number>();
      const guarded = new Set<string>();

      const sessionOf = (computer: string) => {
        const views = session.fromPartition(loopbackPartition(computer));
        if (guarded.has(computer)) return views;
        guarded.add(computer);
        // Its handlers stay for Matter's process: Electron removes none of a session's.
        views.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
        views.setPermissionCheckHandler(() => false);
        views.setDevicePermissionHandler(() => false);
        views.on("will-download", (event) => event.preventDefault());
        views.webRequest.onBeforeRequest((details, callback) => {
          // Not routed now: nothing leaves, so nothing reaches this computer's own loopback.
          if (!routes.has(computer)) return callback({ cancel: true });
          // The bypass doesn't cover an unspecified address, which would reach
          // this computer: read as `localhost`, as every check reads it.
          const url = new URL(details.url);
          const local = specified(url);
          if (local !== url) return callback({ redirectURL: local.href });
          // A document of its own goes only to loopback, whoever started it: the
          // page, a redirect, or the embedder's `src` or `loadURL`, which no
          // guest's navigation event hears.
          callback(
            details.resourceType === "mainFrame" && !loopbackUrl(details.url)
              ? { cancel: true }
              : {},
          );
        });
        return views;
      };

      const route = ({ computer, port }: { computer: string; port: number | null }) =>
        Effect.promise(async () => {
          const views = sessionOf(computer);
          if (port === null) routes.delete(computer);
          await views.setProxy(
            port === null
              ? NOWHERE
              : {
                  mode: "fixed_servers",
                  proxyRules: `http://127.0.0.1:${port}`,
                  proxyBypassRules: BYPASS,
                },
          );
          if (port !== null) routes.set(computer, port);
          // What the last route opened carries nothing more.
          await views.closeAllConnections();
        });

      const login =
        (computer: string): Login =>
        (event, _details, authInfo, callback) => {
          const port = routes.get(computer);
          if (!authInfo.isProxy || authInfo.host !== "127.0.0.1" || authInfo.port !== port) return;
          event.preventDefault();
          callback(computer, Redacted.value(secret));
        };

      const guard = (computer: string, guest: WebContents) => {
        guest.setWindowOpenHandler(() => ({ action: "deny" }));
        guest.on("will-prevent-unload", (event) => event.preventDefault());
        guest.on("login", login(computer));
      };

      return LoopbackViews.of({
        route,
        admit: (preferences, params) => {
          const partition = preferences.partition ?? params.partition;
          const computer = partitionComputer(partition);
          if (computer === undefined || !routes.has(computer)) return false;
          delete preferences.preload;
          delete preferences.session;
          Object.assign(preferences, surfacePreferences(loopbackPartition(computer)), {
            disableDialogs: true,
          });
          return loopbackUrl(params.src ?? "") !== undefined;
        },
        embed: (contents) => {
          contents.on("did-attach-webview", (_event, guest) => {
            const computer = [...guarded].find(
              (each) => guest.session === session.fromPartition(loopbackPartition(each)),
            );
            if (computer !== undefined) guard(computer, guest);
          });
        },
      });
    });
}
