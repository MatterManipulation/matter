import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import type { WebDirectives, WebDispatch } from "../sdk/web.ts";
import { capture } from "./web-capture.ts";
import { commandRefusal } from "./web-rules.ts";
import { changed, liveGuest, type Surface, update } from "./web-surface.ts";

class WebCommandRefused extends matterFailure<WebCommandRefused>()("WEB_COMMAND_REFUSED", {
  fields: { reason: Schema.String },
  message: ({ reason }) => reason,
}) {}
export class WebNotShown extends matterFailure<WebNotShown>()("WEB_NOT_SHOWN", {
  message: "The page hasn't been drawn in a window yet.",
  guidance: "Open the page in its quark.",
  agentGuidance: `A window has to draw it once: wait for its state to say it is attached.`,
}) {}
export class WebStaleRevision extends matterFailure<WebStaleRevision>()("WEB_STALE_REVISION", {
  fields: { revision: Schema.String },
  message: "The page has changed since it was read.",
  guidance: "Check the page again before trying again.",
  agentGuidance: `Read its state again, then send the command for it as it is.\nThe surface has changed since.`,
}) {}

/**
 * Sends one command to the surface's page, for the quark that owns it: a
 * DevTools command of the page's own domains (`commandRefusal`), or
 * Electron's find, zoom, reload and capture. It goes only while the surface
 * has the revision the quark expects, checked right before it is sent, with
 * nothing awaited in between; once it goes, it goes to its end.
 */
export const dispatch = (surface: Surface, { expectedRevision, command }: WebDispatch) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const refused =
        command.kind === "cdp" ? commandRefusal(command.method, command.params ?? {}) : undefined;
      if (refused) return yield* new WebCommandRefused({ reason: refused });
      const state = yield* Ref.get(surface.state);
      const guest = liveGuest(state);
      if (!guest) return yield* new WebNotShown();
      if (expectedRevision !== `${state.revision}`)
        return yield* new WebStaleRevision({ revision: `${state.revision}` });
      const contents = guest.contents;
      switch (command.kind) {
        case "cdp":
          return yield* guest.page.send(command.method, command.params ?? {});
        case "find":
          yield* Ref.update(surface.state, (now) => ({
            ...now,
            find: { text: command.text, active: 0, matches: 0 },
          }));
          contents.findInPage(command.text, {
            forward: command.forward ?? true,
            matchCase: command.matchCase ?? false,
            findNext: !command.next,
          });
          return undefined;
        case "stop-find":
          contents.stopFindInPage(command.keep ? "keepSelection" : "clearSelection");
          yield* update(surface, ({ find: _, ...now }) => now);
          return undefined;
        case "zoom":
          contents.setZoomFactor(command.factor);
          yield* changed(surface);
          return undefined;
        case "reload":
          contents.reload();
          return undefined;
        case "capture":
          return yield* capture(contents, command);
      }
    }),
  );

/** The quark's directives, in force at once. */
export const configure = (surface: Surface, directives: WebDirectives) =>
  Ref.update(surface.state, (now) => ({
    ...now,
    ...(directives.navigation
      ? {
          navigation:
            directives.navigation.kind === "any"
              ? { kind: "any" as const, except: new Set(directives.navigation.except) }
              : { kind: "sites" as const, sites: new Set(directives.navigation.sites) },
        }
      : {}),
    ...(directives.popups ? { popups: directives.popups } : {}),
    ...(directives.shortcuts ? { shortcuts: directives.shortcuts } : {}),
    ...(directives.permissions
      ? {
          permitted: new Set(
            directives.permissions.map(({ permission, site }) => `${permission} ${site}`),
          ),
        }
      : {}),
  }));
