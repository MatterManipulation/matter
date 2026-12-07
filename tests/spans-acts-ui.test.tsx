// @vitest-environment jsdom
// What a quark's window does on another computer than the person's: Matter's
// own chooser answered by that computer, a dropped file's path or transfer,
// and overwrite/drift checks when saving a file.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { started } from "../src/renderer/window-area.ts";
import { ATTACHMENT_MAX_BYTES } from "../src/sdk/attachments.ts";
import { isCodedFailure } from "../src/sdk/coded-error.ts";
import type { QuarkUiModule, QuarkViewProps } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { FolderListing } from "../src/sdk/folders.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { On, useEverywhere, useNavigate } from "../src/sdk/window/everywhere.tsx";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { AT_COMMIT, computer, items, reached, STUDIO, views } from "./spans-fixture.tsx";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

/** Board's code with a place that acts: it reads everywhere, goes to each
 * computer's place, and asks its client. */
function actsCode(): QuarkUiModule {
  function Go({ to }: { to: string }) {
    const navigate = useNavigate<typeof views>();
    return (
      <button type="button" onClick={() => navigate("home", {})}>
        Go to {to}
      </button>
    );
  }
  function Acts({ client }: QuarkViewProps) {
    const everywhere = useEverywhere(items.items);
    const [said, setSaid] = useState("");
    return (
      <section className="acts">
        {everywhere.map(({ on, name }) => (
          <On key={on} on={on}>
            <Go to={name} />
          </On>
        ))}
        <button
          type="button"
          onClick={async () =>
            setSaid(String(await client.pickDirectory("Choose a repository folder")))
          }
        >
          Choose a folder
        </button>
        <button
          type="button"
          onClick={async () => {
            try {
              setSaid(await client.placeFile(dropped));
            } catch (cause) {
              setSaid(isCodedFailure(cause) ? `${cause.code}: ${cause.message}` : "plain");
            }
          }}
        >
          Place a file
        </button>
        <button
          type="button"
          onClick={async () =>
            setSaid(String(await client.pickSaveFile({ suggestedName: "notes.txt" })))
          }
        >
          Save notes
        </button>
        <output className="said">{said}</output>
      </section>
    );
  }
  return { default: defineUi({ views, components: { home: Acts, item: Acts } }) };
}

/** What the person dropped on Board's window, which Place a file places. */
let dropped = new File(["a plan"], "plan.txt");

/** What the Studio's server lists of its folders, by path. */
const STUDIO_FOLDERS: Record<string, FolderListing> = {
  "/home/studio": {
    path: "/home/studio",
    parent: "/home",
    home: "/home/studio",
    separator: "/",
    entries: [{ name: "repos", path: "/home/studio/repos", kind: "folder" }],
  },
  "/home/studio/repos": {
    path: "/home/studio/repos",
    parent: "/home/studio",
    home: "/home/studio",
    separator: "/",
    entries: [],
  },
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** The Mac's own window with the Studio reached, Board's window on the Mac. */
async function both(
  studio: {
    /** The Studio's answer for a folder its list doesn't hold. */
    elsewhere?: (path: string) => Promise<FolderListing>;
    /** The Studio is away, as its connection says once its socket is gone:
     * Board's window is the Studio's from the start. */
    away?: boolean;
  } = {},
) {
  const nativeAsked: string[] = [];
  const asked: (string | undefined)[] = [];
  const macAsked: string[] = [];
  const studioAsked: string[] = [];
  const mac = computer(HERE, "mac", [{ id: "i1", title: "Mac plan" }], AT_COMMIT, {
    bridge: {
      pickDirectory: async (title) => {
        nativeAsked.push(title ?? "");
        return "/native-mac";
      },
      pathOf: () => "/dropped/on/mac",
      files: {
        receive: async ({ name }) => {
          macAsked.push(`receive ${name}`);
          return { path: `/home/mac/.matter/received/1/${name}` };
        },
      },
    },
  });
  const there = computer(STUDIO, "studio", [{ id: "i1", title: "Studio plan" }], undefined, {
    bridge: {
      folders: {
        list: async ({ path }) => {
          asked.push(path);
          const listing = STUDIO_FOLDERS[path ?? "/home/studio"];
          if (!listing && path && studio.elsewhere) return studio.elsewhere(path);
          if (!listing) throw { [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." };
          return listing;
        },
      },
      files: {
        receive: async ({ name, bytes }) => {
          studioAsked.push(`receive ${name} ${new TextDecoder().decode(bytes)}`);
          return { path: `/home/studio/.matter/received/1/${name}` };
        },
      },
    } satisfies Partial<DesktopBridge>,
  });
  saveArea(started([quarkWindow("board", 1, studio.away ? STUDIO : HERE)]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[studio.away ? { ...reached(there), state: { kind: "away" } } : reached(there)]}
        loadQuark={async () => actsCode()}
      />,
    ),
  );
  await act(async () => {});
  await act(async () => {});
  return { nativeAsked, asked, macAsked, studioAsked };
}

/** A computer's `/work` folder, as its server lists it. */
const workListing: FolderListing = {
  path: "/work",
  parent: "/",
  home: "/home/studio",
  separator: "/",
  entries: [
    { name: "data.bin", path: "/work/data.bin", kind: "file" },
    { name: "notes.txt", path: "/work/notes.txt", kind: "file" },
  ],
};

const press = (label: string, scope: ParentNode = document) =>
  act(async () =>
    [...scope.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.getAttribute("aria-label") === label || button.textContent === label)
      ?.click(),
  );
const said = () => container.querySelector(".said")?.textContent;
/** Takes the window to `name`'s place, as a list's row of that computer does. */
async function showOn(name: string) {
  await press(`Go to ${name}`);
  await act(async () => {});
  await act(async () => {});
}

test("at its own computer a quark gets the system's chooser; on another computer Matter's, which that computer lists", async () => {
  const { nativeAsked, asked } = await both();
  await press("Choose a folder");
  expect(said()).toBe("/native-mac");
  expect(nativeAsked).toEqual(["Choose a repository folder"]);
  await showOn("studio");
  await press("Choose a folder");
  await act(async () => {});
  const sheet = document.querySelector<HTMLElement>(".chooser-sheet");
  expect(sheet?.querySelector("h2")?.textContent).toBe("Choose a repository folder on studio");
  expect(asked).toEqual([undefined]);
  await press("repos", sheet ?? document);
  await act(async () => {});
  expect(asked).toEqual([undefined, "/home/studio/repos"]);
  await press("Choose", sheet ?? document);
  await act(async () => {});
  expect(said()).toBe("/home/studio/repos");
  expect(nativeAsked).toHaveLength(1);
});

/** Matter's chooser on screen, and what it shows. */
const sheet = () => document.querySelector<HTMLElement>(".chooser-sheet");
const choose = () =>
  [...(sheet()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.textContent === "Choose",
  );
const rowsOf = () =>
  [...(sheet()?.querySelectorAll(".chooser-row") ?? [])].map((row) => row.textContent);
/** Types `path` into the sheet's path and presses Go. */
async function goTo(path: string) {
  const field = sheet()?.querySelector<HTMLInputElement>('input[aria-label="Path"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, path);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Go", sheet() ?? document);
}

test("Choose answers only the folder on screen while it is the last one asked and read", async () => {
  const slow: { done?: (listing: FolderListing) => void; fail?: (cause: unknown) => void } = {};
  await both({
    elsewhere: (path) =>
      path === "/slow"
        ? new Promise((done, fail) => Object.assign(slow, { done, fail }))
        : Promise.reject({ [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." }),
  });
  await showOn("studio");
  await press("Choose a folder");
  await act(async () => {});
  expect(choose()?.disabled).toBe(false);
  // While another folder is read, what shows is no longer the one asked.
  await goTo("/slow");
  expect(rowsOf()).toEqual(["repos"]);
  expect(choose()?.disabled).toBe(true);
  // A folder that fails leaves the one before on screen, and nothing to choose.
  await goTo("/gone");
  await act(async () => {});
  expect(choose()?.disabled).toBe(true);
  // An answer to an ask since passed by is dropped.
  await act(async () =>
    slow.done?.({ path: "/slow", parent: "/", home: "/home/studio", separator: "/", entries: [] }),
  );
  expect(sheet()?.querySelector("ul")?.getAttribute("aria-label")).toBe("/home/studio");
  expect(choose()?.disabled).toBe(true);
});

test("a dropped file is placed by its own path at the quark's computer, sending nothing, and sent once to another computer, answering the copy's path there", async () => {
  dropped = new File(["a plan"], "plan.txt");
  const { macAsked, studioAsked } = await both();
  await press("Place a file");
  await act(async () => {});
  expect(said()).toBe("/dropped/on/mac");
  await showOn("studio");
  await press("Place a file");
  await act(async () => {});
  expect(said()).toBe("/home/studio/.matter/received/1/plan.txt");
  expect(studioAsked).toEqual(["receive plan.txt a plan"]);
  expect(macAsked).toEqual([]);
});

test("a file placed on another computer that is away, over 32 MB, or a folder, is refused in words naming that computer, and nothing is sent", async () => {
  const away = await both({ away: true });
  dropped = new File(["a plan"], "plan.txt");
  await press("Place a file");
  await act(async () => {});
  expect(said()).toBe("COMPUTER_UNREACHABLE: studio isn't reachable.");
  await act(async () => root.unmount());
  root = createRoot(container);

  const { studioAsked } = await both();
  await showOn("studio");
  dropped = new File([new Uint8Array(ATTACHMENT_MAX_BYTES + 1)], "film.mov");
  await press("Place a file");
  await act(async () => {});
  expect(said()).toBe("FILE_TOO_LARGE: That file is over 32 MB, too large to send to studio.");
  // A folder dropped is a file the browser can't read.
  dropped = new File([], "photos");
  Object.defineProperty(dropped, "arrayBuffer", {
    value: () => Promise.reject(new DOMException("A folder", "NotReadableError")),
  });
  await press("Place a file");
  await act(async () => {});
  expect(said()).toBe(
    "NOT_A_FILE: photos couldn't be read here to send to studio. A folder can't be sent, only a file.",
  );
  expect([...away.studioAsked, ...studioAsked]).toEqual([]);
});

/** The name field of Matter's chooser saving a file. */
const nameField = () => sheet()?.querySelector<HTMLInputElement>('input[aria-label="Name"]');
/** The question a save asks before it replaces a file, while it is asked. */
const replacing = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
    (each) => each !== sheet() && each.textContent?.includes("Replace"),
  );

test("saving over a file of the same name asks once: Cancel goes back to the chooser, Replace answers its path", async () => {
  await both({
    elsewhere: async (path) => {
      if (path === "/work") return workListing;
      throw { [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." };
    },
  });
  await showOn("studio");
  await press("Save notes");
  await act(async () => {});
  await goTo("/work");
  await act(async () => {});
  await press("Save", sheet() ?? document);
  await act(async () => {});
  expect(replacing()?.textContent).toContain("Replace notes.txt?");
  await press("Cancel", replacing() ?? document);
  expect(replacing()).toBeUndefined();
  expect(sheet()).not.toBeNull();
  expect(said()).toBe("");
  await press("Save", sheet() ?? document);
  await act(async () => {});
  await press("Replace", replacing() ?? document);
  expect(said()).toBe("/work/notes.txt");
  expect(sheet()).toBeNull();
});

test("a Name changed while Save's check waits drops that check: no question names one file and replaces another", async () => {
  /** The check Save makes there, held until the test answers it. */
  let answer: (listing: FolderListing) => void = () => undefined;
  let lists = 0;
  await both({
    elsewhere: (path) => {
      if (path !== "/work") throw { [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." };
      lists += 1;
      return lists === 1
        ? Promise.resolve(workListing)
        : new Promise<FolderListing>((answered) => {
            answer = answered;
          });
    },
  });
  await showOn("studio");
  await press("Save notes");
  await act(async () => {});
  await goTo("/work");
  await act(async () => {});
  // Save for notes.txt, which is there; the check waits.
  await press("Save", sheet() ?? document);
  await act(async () => {
    const field = nameField();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "plan.txt",
    );
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => answer(workListing));
  expect(replacing()).toBeUndefined();
  expect(said()).toBe("");
  expect(sheet()).not.toBeNull();
  // Save again asks for the name now in the field.
  await press("Save", sheet() ?? document);
  await act(async () => answer({ ...workListing, entries: [] }));
  expect(said()).toBe("/work/plan.txt");
});
