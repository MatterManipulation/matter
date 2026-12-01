// @vitest-environment jsdom

import {
  LoopbackContext,
  type LoopbackHost,
  type QuarkPeers,
  QuarkPeersContext,
} from "@matter/ui/host";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { LoopbackView } from "../src/sdk/loopback-view.tsx";
import type { Computer, On } from "../src/sdk/window/everywhere.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const STUDIO = "0f9a3c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
const studio: Computer = { on: "studio-run" as On, name: "studio", icon: "desktop", here: false };
/** The window's runs: studio's, by its token, on computer `STUDIO`. */
const PEERS = {
  all: [{ on: "studio-run", computer: STUDIO, name: "studio" }],
} as unknown as QuarkPeers;
const here: Computer = { on: "here" as On, name: "mac", icon: "laptop", here: true };

let container: HTMLDivElement;
let root: Root;
let asked: string[];
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  asked = [];
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** A host whose `show` answers as `answer` does, and `check` as `checked`
 * does (it reaches the page by default), each ask, check and hide kept. */
const hostOf = (
  answer: (computer: string) => Promise<string>,
  checked: (url: string) => Promise<void> = async () => {},
): LoopbackHost => ({
  show: (computer) => {
    asked.push(`show ${computer}`);
    return answer(computer);
  },
  check: (computer, url) => {
    asked.push(`check ${computer} ${url}`);
    return checked(url);
  },
  hide: (computer) => void asked.push(`hide ${computer}`),
  forward: () => Promise.reject(new Error("A view forwards nothing")),
});

const draw = (host: LoopbackHost | null, view: ReactNode) =>
  act(async () =>
    root.render(
      <QuarkPeersContext value={PEERS}>
        <LoopbackContext value={host}>{view}</LoopbackContext>
      </QuarkPeersContext>,
    ),
  );

const CARD = <p>This page shows in Matter on studio.</p>;

test("the card stays where no view can be drawn: here, off loopback, on another device, for a run gone", async () => {
  const host = hostOf(async (computer) => `loopback:${computer}`);
  for (const [host_, computer, url] of [
    [host, here, "http://localhost:5173/"],
    [host, studio, "https://example.com/"],
    [host, studio, "file:///etc/hosts"],
    [null, studio, "http://localhost:5173/"],
    // A run the window holds no more names no computer.
    [host, { ...studio, on: "gone-run" as On }, "http://localhost:5173/"],
  ] as const) {
    await draw(host_, <LoopbackView computer={computer} url={url} fallback={CARD} />);
    expect(container.textContent, url).toBe("This page shows in Matter on studio.");
    expect(container.querySelector("webview")).toBeNull();
  }
  expect(asked).toEqual([]);
});

test("away, it says whose address it is and draws that computer's page in its own session", async () => {
  await draw(
    hostOf(async (computer) => `loopback:${computer}`),
    <LoopbackView computer={studio} url="http://localhost:5173/" fallback={CARD} />,
  );
  expect(container.textContent).toBe("Your view of studio's localhost:5173");
  const view = container.querySelector("webview");
  expect(view?.getAttribute("partition")).toBe(`loopback:${STUDIO}`);
  expect(view?.getAttribute("src")).toBe("http://localhost:5173/");
  expect(view?.getAttribute("title")).toBe("studio's localhost:5173");
  expect(asked).toEqual([`show ${STUDIO}`, `check ${STUDIO} http://localhost:5173/`]);
  act(() => root.unmount());
  expect(asked).toEqual([
    `show ${STUDIO}`,
    `check ${STUDIO} http://localhost:5173/`,
    `hide ${STUDIO}`,
  ]);
  root = createRoot(container);
});

test("an address a dev server prints for every address shows that computer's localhost", async () => {
  await draw(
    hostOf(async (computer) => `loopback:${computer}`),
    <LoopbackView computer={studio} url="http://0.0.0.0:5173/app" fallback={CARD} />,
  );
  expect(container.textContent).toBe("Your view of studio's localhost:5173/app");
  expect(container.querySelector("webview")?.getAttribute("src")).toBe("http://localhost:5173/app");
});

test("a view that can't open says why, and a link out of loopback says it stays", async () => {
  await draw(
    hostOf(async () => {
      throw Object.assign(new Error("Matter can't reach that computer."), {
        code: "LOOPBACK_UNREACHABLE",
      });
    }),
    <LoopbackView computer={studio} url="http://127.0.0.1:3000/app" />,
  );
  expect(container.textContent).toContain("Matter can't reach that computer.");
  await draw(
    hostOf(async (computer) => `loopback:${computer}`),
    <LoopbackView computer={studio} url="http://127.0.0.1:3000/app" />,
  );
  const view = container.querySelector("webview") as HTMLElement;
  await act(async () =>
    view.dispatchEvent(Object.assign(new Event("will-navigate"), { url: "https://example.com/" })),
  );
  expect(container.querySelector("p")?.textContent).toBe("Only studio's localhost opens here.");
});

/** Matter's words for a dev server that isn't running there. */
const nothingAnswers = () =>
  Object.assign(new Error("Nothing answers at studio's localhost:5173."), {
    code: "LOOPBACK_NOTHING_ANSWERS",
    guidance: "Start its dev server there, then try again.",
  });

test("a page that can't load says why by its computer and address, and Try again loads it once it can", async () => {
  let running = false;
  await draw(
    hostOf(
      async (computer) => `loopback:${computer}`,
      async () => {
        if (!running) throw nothingAnswers();
      },
    ),
    <LoopbackView computer={studio} url="http://localhost:5173/" />,
  );
  expect(container.textContent).toContain("Nothing answers at studio's localhost:5173.");
  expect(container.querySelector("webview")).toBeNull();
  running = true;
  const again = [...container.querySelectorAll("button")].find(
    (each) => each.textContent === "Try again",
  );
  await act(async () => again?.click());
  expect(container.querySelector("webview")?.getAttribute("src")).toBe("http://localhost:5173/");
  expect(container.textContent).not.toContain("Nothing answers");
  expect(asked.filter((each) => each.startsWith("check"))).toEqual([
    `check ${STUDIO} http://localhost:5173/`,
    `check ${STUDIO} http://localhost:5173/`,
  ]);
});

test("a page that stops loading later says why; a sub-resource that fails is the page's own", async () => {
  let running = true;
  await draw(
    hostOf(
      async (computer) => `loopback:${computer}`,
      async () => {
        if (!running) throw nothingAnswers();
      },
    ),
    <LoopbackView computer={studio} url="http://localhost:5173/" />,
  );
  const view = container.querySelector("webview") as HTMLElement;
  running = false;
  const failed = (isMainFrame: boolean) =>
    act(async () =>
      view.dispatchEvent(
        Object.assign(new Event("did-fail-load"), {
          isMainFrame,
          errorCode: -324,
          validatedURL: "http://localhost:5173/",
        }),
      ),
    );
  await failed(false);
  expect(container.textContent).not.toContain("Nothing answers");
  await failed(true);
  expect(container.textContent).toContain("Nothing answers at studio's localhost:5173.");
  expect(container.querySelector("button")?.textContent).toBe("Try again");
});

test("a page that didn't load though its computer answers there says so, as Chromium said it, with Try again", async () => {
  await draw(
    hostOf(
      async (computer) => `loopback:${computer}`,
      async () => {},
    ),
    <LoopbackView computer={studio} url="https://localhost:5173/" />,
  );
  const view = container.querySelector("webview") as HTMLElement;
  await act(async () =>
    view.dispatchEvent(
      Object.assign(new Event("did-fail-load"), {
        isMainFrame: true,
        errorCode: -202,
        errorDescription: "ERR_CERT_AUTHORITY_INVALID",
        validatedURL: "https://localhost:5173/",
      }),
    ),
  );
  expect(container.textContent).toContain(
    "studio's localhost:5173 answers, but its page didn't load here (ERR_CERT_AUTHORITY_INVALID).",
  );
  expect(container.querySelector("webview")).toBeNull();
  expect(container.querySelector("button")?.textContent).toBe("Try again");
});
