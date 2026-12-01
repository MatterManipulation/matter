import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { DeskService } from "../contract/desk.ts";
import { DeskLink } from "./desk-link.ts";
import { LoopbackViews } from "./loopback-views.ts";
import type { MainWindow } from "./main-window.ts";
import { Pages } from "./pages.ts";
import type { Recorders } from "./recorder.ts";
import { WebDeskSaid } from "./web-desk.ts";
import { WebPages } from "./web-surfaces.ts";

/**
 * The shell's web surfaces and agents' pages, on Electron's own sessions:
 * what they say is told to the server over the desk's link, in the turn it
 * happens. `home` is Matter's home, where downloads and recordings are
 * staged; `fonts`, Matter's window's font files' folder.
 */
export const webPagesLayer = (
  home: string,
  fonts: string,
): Layer.Layer<WebPages | Pages, never, MainWindow | DeskLink | Recorders> =>
  Pages.layer(fonts).pipe(
    Layer.provideMerge(WebPages.layer(home)),
    Layer.provideMerge(
      Layer.effect(
        WebDeskSaid,
        Effect.map(DeskLink, (link) =>
          WebDeskSaid.of({ said: (event) => link.tell(link.raise.web(event)) }),
        ),
      ),
    ),
  );

/** The calls the server makes of the web surfaces and pages: data in, data
 * or a coded failure out. */
export const webDesk = Effect.gen(function* () {
  const web = yield* WebPages;
  const pages = yield* Pages;
  const views = yield* LoopbackViews;
  return {
    request: web.request,
    gone: (owner) => (owner.kind === "run" ? web.gone(owner.run) : pages.gone(owner.connection)),
    takeShortcuts: web.takeShortcuts,
    shown: web.shown,
    take: web.take,
    showPage: pages.show,
    dropPage: pages.drop,
    loopback: views.route,
    drawPage: ({ html, seen, theme, look }) => pages.draw(html, seen, theme, look),
  } satisfies DeskService<"web">;
});
