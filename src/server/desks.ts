import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { DeskService } from "../contract/desk.ts";
import type { DeskGone } from "../door/desk.ts";

// What only a desktop can do, as the server's owners ask it: each service is
// the desk's connection's (`deskOf`, `src/door/desk.ts`), and fails
// `DESK_UNAVAILABLE` at once while no desk is connected; a test gives its own.
// What each takes and answers is the desk's table (`DESK`, `contract/desk.ts`).

/** Files and links opened in the person's own apps, on the desktop Matter
 * runs on: what the system said went wrong, or none. */
export class OpenDesk extends Context.Service<OpenDesk, DeskService<"open", DeskGone>>()(
  "@matter/OpenDesk",
) {}

/** What the system said when it didn't open a file or link, as an
 * unexpected failure: where nothing a person or a quark does causes it. */
export const openedOrDie = (complaint: string | undefined) =>
  complaint ? Effect.die(new Error(complaint)) : Effect.void;

/** Matter's window as the desktop draws it, and its page's storage. */
export class WindowDesk extends Context.Service<WindowDesk, DeskService<"window", DeskGone>>()(
  "@matter/WindowDesk",
) {}

/** Matter's own update, as the app takes it: Install hands the exact
 * installer reviewed, with the size and sha256 it must still have, to
 * Matter's end (`Handoff`). */
export class UpdateDesk extends Context.Service<UpdateDesk, DeskService<"update", DeskGone>>()(
  "@matter/UpdateDesk",
) {}

/** The shell's web surfaces and agents' pages, as the server calls them:
 * only what the desk's table declares (`DESK.calls.web`). */
export class WebDesk extends Context.Service<WebDesk, DeskService<"web", DeskGone>>()(
  "@matter/WebDesk",
) {}
