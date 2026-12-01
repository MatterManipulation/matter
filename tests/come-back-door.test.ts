// @vitest-environment jsdom
// A paired browser's page while the Matter it came from restarts, over real
// doors at 127.0.0.1 (the socket's close is the door's, `door-socket.test.ts`):
// its socket closes as Matter quits, it asks for its
// document from the door that is stopping, and loads again only from the
// Matter that comes next, never spending its one load into the one that goes.
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { type Closed, QUITTING_CLOSE } from "../src/contract/start.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { comeBack, patienceAt } from "../src/renderer/come-back.ts";
import { served } from "./served-door.ts";

beforeEach(() => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** A Matter's door that answers the page's document. */
const matter = () =>
  served(
    makeDoor<never>(() => {}),
    undefined,
    async () => new Response("<!doctype html>"),
  );

const until = async (done: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20));
};

test("a page open while Matter restarts waits while the stopping Matter answers, and loads again once the next one is up", async () => {
  let now = await matter();
  // The page's socket, as the door closes it when Matter quits.
  let quit: (closed: Closed) => void = () => {};
  const closed = new Promise<Closed>((resolve) => {
    quit = resolve;
  });
  let reloads = 0;
  let asks = 0;
  comeBack(
    { closed, close: () => {}, presence: async () => {}, frames: () => () => {} },
    {
      document: (signal) => {
        asks += 1;
        // The page's signal is the document's; Node's fetch takes its own.
        const own = new globalThis.AbortController();
        signal.addEventListener("abort", () => own.abort(), { once: true });
        return fetch(`http://127.0.0.1:${now.port}/`, {
          cache: "no-cache",
          signal: own.signal,
        }).then(({ status }) => ({ status, notPaired: false }));
      },
      reload: () => {
        reloads += 1;
      },
      reconnecting: () => {},
      ended: () => {},
    },
    patienceAt("127.0.0.1"),
  );
  // Matter quits: its pages close first, its door still up while the rest stops.
  await now.closePages();
  quit({ code: QUITTING_CLOSE, reason: "MATTER_QUITTING" });
  await until(() => asks >= 2, 4_000);
  expect(asks).toBeGreaterThanOrEqual(2);
  expect(reloads).toBe(0);
  // The next Matter is up: the page comes back by itself, once.
  const next = await matter();
  onTestFinished(next.close);
  now = next;
  await until(() => reloads > 0, 8_000);
  expect(reloads).toBe(1);
}, 20_000);
