// @vitest-environment jsdom
// What a quark's window does on another computer than the person's: Matter's
// own chooser answered by that computer, whether the person is there
// (`useHere`), a dropped file's path, a refusal its code reads, `RunOn`
// moving the box's words between the two installations' drafts, and the
// head's one line for what the window can't read.
import { RunOn } from "@matter/ui";
import { act, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { keepQuarks } from "../src/renderer/shell/kept-quarks.ts";
import { started } from "../src/renderer/window-area.ts";
import { ATTACHMENT_MAX_BYTES } from "../src/sdk/attachments.ts";
import { isCodedFailure } from "../src/sdk/coded-error.ts";
import type { QuarkDescriptor, QuarkUiModule, QuarkViewProps } from "../src/sdk/contracts.ts";
import type { DesktopBridge, QuarkSourceView } from "../src/sdk/desktop.ts";
import type { FolderListing } from "../src/sdk/folders.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { defineUi } from "../src/sdk/ui.ts";
import {
  On,
  useEverywhere,
  useHere,
  useNavigate,
  useUnreached,
} from "../src/sdk/window/everywhere.tsx";
import type { DraftPlace } from "../src/ui/conversation/draft-place.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { intoDraft } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { WAIT_SHOWN_AFTER_MS } from "../src/ui/shown-wait.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { AT_COMMIT, computer, items, reached, STUDIO, views } from "./spans-fixture.tsx";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

/** Board's code with a place that acts: it reads everywhere, says whether the
 * person is there, goes to each computer's place, places `RunOn` beside its
 * box, and asks its client. */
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
    const here = useHere();
    const unreached = useUnreached();
    const [said, setSaid] = useState("");
    return (
      <section className="acts">
        <p className="here">{here ? "here" : "away"}</p>
        <p className="reads">{everywhere.map(({ name }) => name).join(", ")}</p>
        <p className="unreached">{unreached.map(({ name }) => name).join(", ")}</p>
        {everywhere.map(({ on, name }) => (
          <On key={on} on={on}>
            <Go to={name} />
          </On>
        ))}
        <RunOn draft="start" />
        <button
          type="button"
          onClick={async () =>
            setSaid(String(await client.pickDirectory("Choose a repository folder")))
          }
        >
          Choose a folder
        </button>
        <button type="button" onClick={() => setSaid(String(client.pathOf(new File([], "x"))))}>
          Path of a file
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
          onClick={async () => {
            try {
              await client.openPath("/x");
              setSaid("opened");
            } catch (cause) {
              setSaid(isCodedFailure(cause) ? `${cause.code}: ${cause.message}` : "plain");
            }
          }}
        >
          Open a path
        </button>
        <button
          type="button"
          onClick={async () =>
            setSaid(String(await client.pickSaveFile({ suggestedName: "notes.txt" })))
          }
        >
          Save notes
        </button>
        {FILES.map((path) => (
          <Fragment key={path}>
            <button type="button" onClick={() => void client.openPath(path)}>
              Open {path}
            </button>
            <button type="button" onClick={() => void client.showInFolder(path)}>
              Show {path}
            </button>
          </Fragment>
        ))}
        <output className="said">{said}</output>
      </section>
    );
  }
  return { default: defineUi({ views, components: { home: Acts, item: Acts } }) };
}

/** What the person dropped on Board's window, which Place a file places. */
let dropped = new File(["a plan"], "plan.txt");

/** The files Board's place opens, and shows in their folder. */
const FILES = ["/work/shot.png", "/work/plan.pdf", "/work/data.bin", "/work/notes.txt"];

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
    source?: QuarkSourceView;
    quark?: Partial<QuarkDescriptor>;
    /** The Studio's answer for a folder its list doesn't hold. */
    elsewhere?: (path: string) => Promise<FolderListing>;
    /** The Studio is away, as its connection says once its socket is gone:
     * Board's window is the Studio's from the start. */
    away?: boolean;
  } = {},
  /** The Mac's page is a browser's, as on a phone, not Matter's window. */
  phone = false,
) {
  const nativeAsked: string[] = [];
  const asked: (string | undefined)[] = [];
  /** What the Mac's desktop was asked to open or show, and the folders its server listed. */
  const macAsked: string[] = [];
  /** What the Studio's desktop was asked to open or show. */
  const studioAsked: string[] = [];
  const mac = computer(HERE, "mac", [{ id: "i1", title: "Mac plan" }], AT_COMMIT, {
    bridge: {
      inApp: !phone,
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
      openPath: async (path) => void macAsked.push(`open ${path}`),
      showInFolder: async (path) => void macAsked.push(`show ${path}`),
      pickSaveFile: async (request) => {
        macAsked.push(`save ${request?.suggestedName}`);
        return "/native-mac/notes.txt";
      },
      folders: {
        list: async ({ path }) => {
          macAsked.push(`list ${path}`);
          return workListing;
        },
      },
    },
  });
  const there = computer(STUDIO, "studio", [{ id: "i1", title: "Studio plan" }], studio.source, {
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
      // As this page holds another computer's desktop: done there only (`elsewhere`).
      openPath: (path) => {
        studioAsked.push(`open ${path}`);
        return Promise.reject({
          [IPC_FAILURE]: true,
          code: "ON_THE_COMPUTER",
          message: "This is done in Matter on studio.",
        });
      },
      showInFolder: (path) => {
        studioAsked.push(`show ${path}`);
        return Promise.reject({
          [IPC_FAILURE]: true,
          code: "ON_THE_COMPUTER",
          message: "This is done in Matter on studio.",
        });
      },
    } satisfies Partial<DesktopBridge>,
    ...(studio.quark ? { quark: studio.quark } : {}),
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

test("a second ask with the same words is its own: the chooser starts again, and the first is answered nothing", async () => {
  await both();
  await showOn("studio");
  await press("Choose a folder");
  await act(async () => {});
  await press("repos", sheet() ?? document);
  await act(async () => {});
  expect(sheet()?.querySelector("ul")?.getAttribute("aria-label")).toBe("/home/studio/repos");
  await press("Choose a folder");
  await act(async () => {});
  expect(said()).toBe("null");
  expect(sheet()?.querySelector("ul")?.getAttribute("aria-label")).toBe("/home/studio");
  expect(rowsOf()).toEqual(["repos"]);
});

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

test("a folder pressed that is slow to read says so on its own row, by the timing rule, over the listing it came from, until its own comes", async () => {
  const slow: { done?: (listing: FolderListing) => void } = {};
  await both({
    elsewhere: (path) =>
      path === "/top"
        ? Promise.resolve({
            path: "/top",
            parent: "/",
            home: "/home/studio",
            separator: "/",
            entries: [{ name: "slow", path: "/slow", kind: "folder" }],
          })
        : path === "/slow"
          ? new Promise((done) => Object.assign(slow, { done }))
          : Promise.reject({ [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." }),
  });
  await showOn("studio");
  await press("Choose a folder");
  await act(async () => {});
  await goTo("/top");
  await act(async () => {});
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const row = () =>
    [...(sheet()?.querySelectorAll<HTMLElement>(".chooser-row") ?? [])].find(
      (each) => each.textContent === "slow",
    );
  await press("slow", sheet() ?? document);
  // A fast folder shows nothing in between: the row says it opens only once the wait lasts.
  expect(row()?.getAttribute("aria-busy")).toBeNull();
  await act(async () => void vi.advanceTimersByTime(WAIT_SHOWN_AFTER_MS));
  expect(row()?.getAttribute("aria-busy")).toBe("true");
  expect(rowsOf()).toEqual(["slow"]);
  await act(async () =>
    slow.done?.({ path: "/slow", parent: "/", home: "/home/studio", separator: "/", entries: [] }),
  );
  expect(sheet()?.querySelector("ul")?.getAttribute("aria-label")).toBe("/slow");
  expect(rowsOf()).toEqual([]);
});

test("on another computer the person isn't there: useHere says so, a dropped file has no path, and a refusal is coded", async () => {
  await both();
  expect(container.querySelector(".here")?.textContent).toBe("here");
  await press("Path of a file");
  expect(said()).toBe("/dropped/on/mac");
  await showOn("studio");
  expect(container.querySelector(".here")?.textContent).toBe("away");
  await press("Path of a file");
  expect(said()).toBe("null");
  await press("Open a path");
  await act(async () => {});
  expect(said()).toBe("opened");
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

test("on a phone a dropped file is sent to the quark's computer, which has no path of the phone's", async () => {
  dropped = new File(["a plan"], "plan.txt");
  const { macAsked } = await both({}, true);
  await press("Place a file");
  await act(async () => {});
  expect(said()).toBe("/home/mac/.matter/received/1/plan.txt");
  expect(macAsked).toEqual(["receive plan.txt"]);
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

/** What the page fetched of a computer's served files: each address with its
 * method; a file answers with `size` bytes. */
function servedFiles(size = 2048, missing: readonly string[] = []) {
  const fetched: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    fetched.push(`${init?.method ?? "GET"} ${String(url)}`);
    if (missing.includes(String(url))) return new Response(null, { status: 404 });
    return new Response(init?.method === "HEAD" ? null : new Uint8Array(size), {
      headers: { "content-length": String(size) },
    });
  });
  onTestFinished(() => void vi.restoreAllMocks());
  return fetched;
}
/** Matter's file sheet on screen. */
const fileSheet = () => document.querySelector<HTMLElement>(".file-sheet");
const STUDIO_FILE = (path: string) => `/files-of-studio/${encodeURIComponent(path)}`;

test("a file a quark opens on another computer shows in Matter's sheet, from its served address: a picture large, a PDF or text in a frame, anything else by its name and size with Save a copy", async () => {
  const fetched = servedFiles();
  const { macAsked, studioAsked } = await both();
  await showOn("studio");

  await press("Open /work/shot.png");
  const picture = document.querySelector<HTMLElement>('[role="dialog"][aria-label="shot.png"]');
  expect(picture?.querySelector("img")?.getAttribute("src")).toBe(STUDIO_FILE("/work/shot.png"));
  await press("Close", picture ?? document);
  expect(document.querySelector('[aria-label="shot.png"]')).toBeNull();

  for (const [path, name] of [
    ["/work/plan.pdf", "plan.pdf"],
    ["/work/notes.txt", "notes.txt"],
  ] as const) {
    await press(`Open ${path}`);
    await act(async () => {});
    const frame = fileSheet()?.querySelector("iframe");
    expect(frame?.getAttribute("src")).toBe(STUDIO_FILE(path));
    expect(fileSheet()?.textContent).toBe(name);
    await press("Close", fileSheet() ?? document);
    expect(fileSheet()).toBeNull();
  }

  await press("Open /work/data.bin");
  await act(async () => {});
  expect(fileSheet()?.textContent).toBe("data.bin2 kBSave a copy");
  const saved: { name: string; href: string }[] = [];
  Object.assign(URL, { createObjectURL: () => "blob:copy", revokeObjectURL: () => {} });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push({ name: this.download, href: this.href });
  });
  await press("Save a copy", fileSheet() ?? document);
  await act(async () => {});
  expect(saved).toEqual([{ name: "data.bin", href: "blob:copy" }]);
  expect(fetched).toEqual([
    `HEAD ${STUDIO_FILE("/work/plan.pdf")}`,
    `HEAD ${STUDIO_FILE("/work/notes.txt")}`,
    `HEAD ${STUDIO_FILE("/work/data.bin")}`,
    `GET ${STUDIO_FILE("/work/data.bin")}`,
  ]);
  expect(macAsked).toEqual([]);
  expect(studioAsked).toEqual([]);
  expect(document.body.textContent).not.toContain("This is done in Matter on");
});

test("at its own computer, in Matter's window, a quark's file opens and shows in its folder by that computer's desktop, with no sheet", async () => {
  const { macAsked } = await both();
  await press("Open /work/plan.pdf");
  await press("Show /work/notes.txt");
  expect(macAsked).toEqual(["open /work/plan.pdf", "show /work/notes.txt"]);
  expect(fileSheet()).toBeNull();
  expect(sheet()).toBeNull();
});

test("on a phone, a quark's file opens in the same sheet, from the address the computer serves it at, and never in a tab", async () => {
  servedFiles();
  const opened = vi.spyOn(window, "open").mockImplementation(() => null);
  const { macAsked } = await both({}, true);
  await press("Open /work/plan.pdf");
  await act(async () => {});
  expect(fileSheet()?.querySelector("iframe")?.getAttribute("src")).toBe(
    `/files-of-mac/${encodeURIComponent("/work/plan.pdf")}`,
  );
  expect(opened).not.toHaveBeenCalled();
  expect(macAsked).toEqual([]);
  // A phone's web view saves nothing a page hands it: no Save a copy there.
  await press("Close", fileSheet() ?? document);
  await press("Open /work/data.bin");
  await act(async () => {});
  expect(fileSheet()?.textContent).toBe("data.bin2 kB");
});

test("a file opened while its computer is away says it isn't reachable, in the words its windows say it in, and draws no frame", async () => {
  const fetched = servedFiles();
  await both({ away: true });
  for (const path of ["/work/plan.pdf", "/work/shot.png", "/work/data.bin"]) {
    await press(`Open ${path}`);
    await act(async () => {});
    expect(fileSheet()?.querySelector('[role="alert"]')?.textContent).toMatch(/isn't reachable\.$/);
    expect(document.querySelector("iframe, .conversation-viewer img")).toBeNull();
    await press("Close", fileSheet() ?? document);
  }
  expect(fetched).toEqual([]);
});

test("an address that answers no file says so in place of the frame, the size and the picture", async () => {
  servedFiles(2048, [STUDIO_FILE("/work/plan.pdf"), STUDIO_FILE("/work/data.bin")]);
  await both();
  await showOn("studio");
  for (const path of ["/work/plan.pdf", "/work/data.bin"]) {
    await press(`Open ${path}`);
    await act(async () => {});
    expect(fileSheet()?.querySelector('[role="alert"]')?.textContent).toBe(
      "That file couldn't be opened.",
    );
    expect(fileSheet()?.querySelector("iframe")).toBeNull();
    expect(fileSheet()?.textContent).not.toContain("Save a copy");
    await press("Close", fileSheet() ?? document);
  }
  await press("Open /work/shot.png");
  await act(async () =>
    document.querySelector(".conversation-viewer img")?.dispatchEvent(new Event("error")),
  );
  expect(document.querySelector(".conversation-viewer")).toBeNull();
  expect(fileSheet()?.querySelector('[role="alert"]')?.textContent).toBe(
    "That file couldn't be opened.",
  );
});

test("Show in folder on another computer opens Matter's chooser at the file's folder there, the file marked, with Copy path and Close", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.assign(navigator, { clipboard: { writeText } });
  const { asked, studioAsked } = await both({
    elsewhere: async (path) => {
      if (path === "/work/notes.txt/..") return workListing;
      throw { [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." };
    },
  });
  await showOn("studio");
  await press("Show /work/notes.txt");
  await act(async () => {});
  expect(sheet()?.querySelector("h2")?.textContent).toBe("notes.txt on studio");
  expect(asked).toEqual(["/work/notes.txt/.."]);
  expect(sheet()?.querySelector("ul")?.getAttribute("aria-label")).toBe("/work");
  const marked = [...(sheet()?.querySelectorAll(".chooser-row") ?? [])].filter(
    (row) => row.getAttribute("aria-pressed") === "true",
  );
  expect(marked.map((row) => row.textContent)).toEqual(["notes.txt"]);
  const actions = [...(sheet()?.querySelectorAll(".pairing-sheet-actions button") ?? [])];
  expect(actions.map((button) => button.textContent)).toEqual(["Close", "Open", "Copy path"]);
  await press("Copy path", sheet() ?? document);
  expect(writeText).toHaveBeenCalledWith("/work/notes.txt");
  await press("Close", sheet() ?? document);
  expect(sheet()).toBeNull();
  expect(studioAsked).toEqual([]);
});

test("in Show in folder, the marked file opens in Matter's sheet by Open, by Enter or by a double press on its row, and closing it goes back to the folder", async () => {
  servedFiles();
  await both({
    elsewhere: async (path) => {
      if (path === "/work/notes.txt/..") return workListing;
      throw { [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." };
    },
  });
  await showOn("studio");
  await press("Show /work/notes.txt");
  await act(async () => {});
  await press("Open", sheet() ?? document);
  await act(async () => {});
  expect(fileSheet()?.querySelector("iframe")?.getAttribute("src")).toBe(
    STUDIO_FILE("/work/notes.txt"),
  );
  await press("Close", fileSheet() ?? document);
  expect(fileSheet()).toBeNull();
  expect(sheet()).not.toBeNull();
  const row = (name: string) =>
    [...(sheet()?.querySelectorAll<HTMLElement>(".chooser-row") ?? [])].find(
      (each) => each.textContent === name,
    );
  await act(async () => {
    row("data.bin")?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  await act(async () => {});
  expect(fileSheet()?.querySelector("h2")?.textContent).toBe("data.bin");
  await press("Close", fileSheet() ?? document);
  await act(async () => {
    row("notes.txt")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  await act(async () => {});
  expect(fileSheet()?.querySelector("h2")?.textContent).toBe("notes.txt");
});

test("on a phone, Show in folder opens the same chooser, at the file's folder on its computer", async () => {
  const { macAsked } = await both({}, true);
  await press("Show /work/notes.txt");
  await act(async () => {});
  expect(sheet()?.querySelector("h2")?.textContent).toBe("notes.txt on mac");
  expect(macAsked).toEqual(["list /work/notes.txt/.."]);
});

/** The name field of Matter's chooser saving a file. */
const nameField = () => sheet()?.querySelector<HTMLInputElement>('input[aria-label="Name"]');
/** The question a save asks before it replaces a file, while it is asked. */
const replacing = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
    (each) => each !== sheet() && each.textContent?.includes("Replace"),
  );

test("at its own computer a quark's save asks the system's chooser; on another computer Matter's, which answers the path there", async () => {
  const { macAsked } = await both({
    elsewhere: async (path) => {
      if (path === "/work") return workListing;
      throw { [IPC_FAILURE]: true, code: "FOLDER_MISSING", message: "Gone." };
    },
  });
  await press("Save notes");
  expect(said()).toBe("/native-mac/notes.txt");
  expect(macAsked).toEqual(["save notes.txt"]);
  expect(sheet()).toBeNull();

  await showOn("studio");
  await press("Save notes");
  await act(async () => {});
  expect(sheet()?.querySelector("h2")?.textContent).toBe("Save a file on studio");
  expect(nameField()?.value).toBe("notes.txt");
  const actions = [...(sheet()?.querySelectorAll(".pairing-sheet-actions button") ?? [])];
  expect(actions.map((button) => button.textContent)).toEqual(["Cancel", "Save"]);
  await press("Save", sheet() ?? document);
  await act(async () => {});
  expect(replacing()).toBeUndefined();
  expect(said()).toBe("/home/studio/notes.txt");
  expect(sheet()).toBeNull();
  expect(macAsked).toEqual(["save notes.txt"]);
});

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

test("on a phone a quark's save shows the same chooser on its computer, and never asks its desktop", async () => {
  const { macAsked } = await both({}, true);
  await press("Save notes");
  await act(async () => {});
  expect(sheet()?.querySelector("h2")?.textContent).toBe("Save a file on mac");
  // Another name typed, as a finger or the keyboard types it.
  await act(async () => {
    const field = nameField();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "plan.txt",
    );
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save", sheet() ?? document);
  await act(async () => {});
  expect(said()).toBe("/work/plan.txt");
  expect(macAsked.filter((each) => each.startsWith("save"))).toEqual([]);
});

test("RunOn shows this view on the other computer and moves the box's words into that computer's draft, after what it held", async () => {
  await both();
  const draft = (installation: string): DraftPlace => ({
    kind: "new",
    installation,
    draft: "start",
  });
  intoDraft(HERE, draft("board-mac") as never, "Tidy the inbox");
  intoDraft(STUDIO, draft("board-studio") as never, "Earlier words");
  const runOn = container.querySelector<HTMLElement>('button[aria-label^="Run on"]');
  await act(async () => runOn?.click());
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
    each.textContent?.startsWith("studio"),
  );
  await act(async () => row?.click());
  await act(async () => {});
  expect(keptDraft(STUDIO, draft("board-studio")).text).toBe("Earlier words\n\nTidy the inbox");
  expect(keptDraft(HERE, draft("board-mac")).text).toBe("");
  expect(container.querySelector(".window-title-on")?.textContent).toBe(" · studio");
});

test("a window that reads everywhere says in its head what it can't read: another version, a quark not ready", async () => {
  await both({ source: { ...AT_COMMIT, commit: "c".repeat(40) } });
  expect(container.querySelector(".away-chrome-spans-text")?.textContent).toBe(
    "Board on studio is another version",
  );
  expect(container.querySelector(".reads")?.textContent).toBe("mac");
  // Another version isn't at the window's source: its quark isn't told of it.
  expect(container.querySelector(".unreached")?.textContent).toBe("");
  await act(async () => root.unmount());
  root = createRoot(container);
  await both({ quark: { status: "starting" } });
  expect(container.querySelector(".away-chrome-spans-text")?.textContent).toBe(
    "Board isn't ready on studio",
  );
  // The same computer the head names, told to the window's quark.
  expect(container.querySelector(".unreached")?.textContent).toBe("studio");
});

/** The Mac's Board window, with the Studio connected and its quarks not said
 * yet, as Matter opens while it answers; the device having kept the Studio's
 * Board from an earlier run where `kept`. */
async function studioUnsaid(kept: boolean) {
  const mac = computer(HERE, "mac", [{ id: "i1", title: "Mac plan" }], AT_COMMIT, {
    bridge: {
      computers: {
        ...desktopBridge().computers,
        snapshot: async () => ({
          ok: true,
          computers: [{ id: STUDIO, name: "studio", origin: "https://studio.example" }],
        }),
        ticket: () => new Promise(() => {}),
      },
    },
  });
  if (kept) {
    const [board] = (await computer(STUDIO, "studio", []).matter.state()).quarks;
    if (!board) throw new Error("Board isn't installed");
    keepQuarks(STUDIO, [{ ...board, computer: STUDIO }]);
  }
  const there = computer(STUDIO, "studio", [], AT_COMMIT, {
    bridge: { state: () => new Promise(() => {}) },
  });
  saveArea(started([quarkWindow("board", 1, HERE)]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[reached(there)]}
        loadQuark={async () => actsCode()}
      />,
    ),
  );
  await act(async () => {});
  await act(async () => {});
}

test("opened while another computer hasn't said its quarks, a window's quark is told it may hold its things where the device kept its Board, and not where it knows nothing of it", async () => {
  await studioUnsaid(true);
  expect(container.querySelector(".unreached")?.textContent).toBe("studio");
  await act(async () => root.unmount());
  localStorage.clear();
  root = createRoot(container);
  await studioUnsaid(false);
  expect(container.querySelector(".acts")).not.toBeNull();
  expect(container.querySelector(".unreached")?.textContent).toBe("");
});
