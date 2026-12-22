// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import type { Connection } from "../src/renderer/connections.ts";
import { FolderChooserSheet } from "../src/renderer/FolderChooser.tsx";
import { choosingAtom } from "../src/renderer/shell/chooser.ts";
import type { FolderListing } from "../src/sdk/folders.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("a file shown in its folder is brought into view", async () => {
  // Arrange
  const seen: (string | null)[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    seen.push(this.textContent);
  };
  const listing: FolderListing = {
    path: "/home/ada",
    parent: "/home",
    home: "/home/ada",
    separator: "/",
    entries: ["a.txt", "notes.md", "z.txt"].map((name) => ({
      name,
      path: `/home/ada/${name}`,
      kind: "file" as const,
    })),
  };
  const registry = AtomRegistry.make();
  registry.set(choosingAtom, {
    id: 1,
    connection: {
      computer: { id: "studio", name: "studio" },
      matter: { folders: { list: async () => listing } },
    } as unknown as Connection,
    ask: { kind: "show", path: "/home/ada/notes.md" },
    answer: () => {},
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));

  // Act
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <FolderChooserSheet />
      </RegistryContext.Provider>,
    ),
  );

  // Assert
  expect(seen).toEqual(["notes.md"]);
  await act(async () => root.unmount());
});
