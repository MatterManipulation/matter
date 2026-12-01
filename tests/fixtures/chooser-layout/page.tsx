import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createRoot } from "react-dom/client";
import type { Connection } from "../../../src/renderer/connections.ts";
import { FolderChooserSheet } from "../../../src/renderer/FolderChooser.tsx";
import { choosingAtom } from "../../../src/renderer/shell/chooser.ts";
import type { FolderAsk, FolderListing } from "../../../src/sdk/folders.ts";
import "../../../src/renderer/index.css";

/** Another computer's folders: a home of many, a deep folder with none, and
 * each folder on the way down holding the next. */
const HOME = "/home/person";
const EMPTY = `${HOME}/Documents/projects/matter-agents/tmp/proof-look-y/repos/hello`;
const parentOf = (path: string) =>
  path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/";
const folder = (path: string) => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  kind: "folder" as const,
});
/** The folder after `path` on the way down to the empty one. */
const next = (path: string) => {
  const end = EMPTY.indexOf("/", path.length + 1);
  return end === -1 ? EMPTY : EMPTY.slice(0, end);
};
const list = async ({ path = HOME }: FolderAsk): Promise<FolderListing> => ({
  path,
  parent: parentOf(path),
  home: HOME,
  separator: "/",
  entries:
    path === HOME
      ? Array.from({ length: 20 }, (_, at) => folder(`${HOME}/folder-${at + 1}`))
      : EMPTY.startsWith(`${path}/`)
        ? [folder(next(path))]
        : [],
});

const registry = AtomRegistry.make();
registry.set(choosingAtom, {
  id: 1,
  connection: {
    computer: { id: "studio", name: "studio" },
    matter: { folders: { list } },
  } as unknown as Connection,
  ask: { kind: "choose", files: false, title: "Choose a repository folder" },
  answer: (path) => {
    registry.set(choosingAtom, null);
    document.body.dataset.answered = String(path);
  },
});

createRoot(document.getElementById("root") as HTMLElement).render(
  <RegistryContext.Provider value={registry}>
    <FolderChooserSheet />
  </RegistryContext.Provider>,
);
