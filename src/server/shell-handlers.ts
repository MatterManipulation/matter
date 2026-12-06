import * as Effect from "effect/Effect";
import { editorLink, webUrl } from "../contract/web-url.ts";
import type { Answers } from "../door/dispatch.ts";
import { Home } from "../home/home.ts";
import { ChooserDesk } from "./choosers.ts";
import { OpenDesk, openedOrDie } from "./desks.ts";
import { connectCommands } from "./outside-agents.ts";

/** What the person chose, or null when they didn't. */
const chosen = <E, R>(choice: Effect.Effect<string | undefined, E, R>) =>
  Effect.map(choice, (path) => path ?? null);

/** The system's own: pickers, a file opened or shown in its folder, a web
 * page in the person's browser, and Matter's commands in their terminal. */
export function registerShellIpc(answer: Answers<ChooserDesk | OpenDesk | Home>["answer"]) {
  answer("matter.pickDirectory", (title) =>
    chosen(ChooserDesk.use((desk) => desk.folder({ title }))),
  );
  answer("matter.pickFile", (request = {}) =>
    chosen(ChooserDesk.use((desk) => desk.file(request))),
  );
  answer("matter.pickSaveFile", (request = {}) =>
    chosen(ChooserDesk.use((desk) => desk.saveAs(request))),
  );
  answer("matter.openPath", (path) =>
    Effect.flatMap(
      OpenDesk.use((desk) => desk.file(path)),
      openedOrDie,
    ),
  );
  answer("matter.showInFolder", (path) => OpenDesk.use((desk) => desk.showInFolder(path)));
  answer("matter.connectCommands", () =>
    Effect.map(Home, ({ path: home }) => connectCommands(home, process.platform)),
  );
  // A web page, or an editor's link to another computer's folder, which
  // opens in the editor on this one (Code's Open in from another computer).
  answer("matter.openExternal", (url) => {
    const link = webUrl(url) ?? editorLink(url);
    if (!link) return Effect.die(new Error("Only web URLs and editor links can be opened"));
    return Effect.flatMap(
      OpenDesk.use((desk) => desk.link(link)),
      openedOrDie,
    );
  });
}
