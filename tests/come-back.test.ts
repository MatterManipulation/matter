// @vitest-environment jsdom
// How a page with no preload comes back by itself, on a test clock: its
// presence as the probe of its socket, "Reconnecting" after a second and what
// to check after ten, its document asked again with backoff to five seconds
// and a deadline, only while the page shows, the reload only on an answer it
// shows for, once, and the unpaired close and a 404 for good.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type Closed,
  PRESENCE_PACE_MS,
  QUITTING_CLOSE,
  UNPAIRED_CLOSE,
} from "../src/contract/start.ts";
import {
  ASK_LIMIT_MS,
  comeBack,
  PROBE_LIMIT_MS,
  patienceAt,
  RECONNECTING_AFTER_MS,
  RETRY_CAP_MS,
  retryDelay,
  STILL_AWAY_AFTER_MS,
  TAILNET_PACE_MS,
  TAILNET_PROBE_LIMIT_MS,
} from "../src/renderer/come-back.ts";
import type { Presence } from "../src/sdk/desktop.ts";

let shown: DocumentVisibilityState = "visible";
beforeEach(() => {
  vi.useFakeTimers();
  shown = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => shown);
  vi.spyOn(Math, "random").mockReturnValue(0);
});
/** Each page a test opened, ended after it by the unpaired close, so none
 * hears the next test's events. */
const opened: ((closed: Closed) => void)[] = [];
afterEach(async () => {
  for (const close of opened.splice(0)) close({ code: UNPAIRED_CLOSE, reason: "" });
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The page shows, or hides, as a browser tells it. */
const show = (now: DocumentVisibilityState) => {
  shown = now;
  document.dispatchEvent(new Event("visibilitychange"));
};

/** A page's connection and what it did, where the test settles each
 * presence reply and each ask for the document: a page at `host`. */
function page(host = "localhost") {
  let close: (closed: Closed) => void = () => {};
  const closed = new Promise<Closed>((resolve) => {
    close = resolve;
  });
  opened.push((how) => close(how));
  const said: { presence: Presence; at: number; reply: () => void }[] = [];
  /** Who hears each frame the socket brings. */
  const hearing = new Set<() => void>();
  const asked: {
    /** Answers with `status`, Matter's own "not paired" word with it when `notPaired`. */
    answer: (status: number, notPaired?: boolean) => void;
    fail: () => void;
    given: AbortSignal;
  }[] = [];
  const did = {
    closed: 0,
    reconnecting: [] as (string | null)[],
    reloads: 0,
    ended: [] as string[],
  };
  comeBack(
    {
      closed,
      close: () => {
        did.closed += 1;
      },
      presence: (presence) =>
        new Promise((reply) =>
          said.push({ presence, at: Date.now(), reply: () => reply(undefined) }),
        ),
      frames: (heard) => {
        hearing.add(heard);
        return () => hearing.delete(heard);
      },
    },
    {
      document: (given) =>
        new Promise((answer, fail) =>
          asked.push({
            answer: (status, notPaired = false) => answer({ status, notPaired }),
            fail: () => fail(new Error("unreachable")),
            given,
          }),
        ),
      reload: () => {
        did.reloads += 1;
      },
      reconnecting: (check) => {
        did.reconnecting.push(check ?? null);
      },
      ended: (why) => {
        did.ended.push(why.message);
      },
    },
    patienceAt(host),
  );
  return {
    said,
    asked,
    did,
    lost: (code = 1006) => close({ code, reason: "" }),
    /** A frame arrives on the socket, of anything. */
    frame: () => {
      for (const heard of hearing) heard();
    },
  };
}

/** Lets what settled run, then `ms` of the test clock pass. */
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

test("a visible page says its presence at once and on its pace; a reply in time keeps the socket", async () => {
  const { said, did } = page();
  expect(said.map((each) => each.presence.visible)).toEqual([true]);
  said[0]?.reply();
  await pass(PRESENCE_PACE_MS - 1);
  expect(said).toHaveLength(1);
  await pass(1);
  expect(said).toHaveLength(2);
  said[1]?.reply();
  await pass(PROBE_LIMIT_MS);
  expect(did.closed).toBe(0);
  // Hidden, it says so once and paces nothing; shown, it says so again.
  show("hidden");
  expect(said.at(-1)?.presence.visible).toBe(false);
  said.at(-1)?.reply();
  await pass(PRESENCE_PACE_MS * 3);
  expect(said).toHaveLength(3);
  show("visible");
  expect(said).toHaveLength(4);
});

test("a hidden page never says it has the person's focus, whatever the browser says of its window", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { said } = page();
  expect(said.at(-1)?.presence).toEqual({ visible: true, focused: true });
  said.at(-1)?.reply();
  await pass();
  show("hidden");
  expect(said.at(-1)?.presence).toEqual({ visible: false, focused: false });
});

test("a reply later than three seconds closes the socket, and the page asks for its document", async () => {
  const { asked, did } = page();
  await pass(PROBE_LIMIT_MS - 1);
  expect(did.closed).toBe(0);
  await pass(1);
  expect(did.closed).toBe(1);
  expect(asked).toHaveLength(1);
});

test("over the person's Tailscale network the page says its presence every five seconds, and fifteen seconds with no reply to the one out closes the socket", async () => {
  const { said, asked, did } = page("studio.example.ts.net");
  said[0]?.reply();
  await pass(TAILNET_PACE_MS - 1);
  expect(said).toHaveLength(1);
  await pass(1);
  expect(said).toHaveLength(2);
  await pass(TAILNET_PROBE_LIMIT_MS - 1);
  expect(did.closed).toBe(0);
  await pass(1);
  expect(did.closed).toBe(1);
  expect(asked).toHaveLength(1);
});

test("a change of the page's presence is said at once, even while a check waits for its reply", () => {
  const { said } = page("100.101.102.103");
  show("hidden");
  expect(said.map((each) => each.presence.visible)).toEqual([true, false]);
});

test("over Tailscale, a link that turns slow keeps the socket while frames arrive: eight seconds each way for a minute, a turn streaming its first twenty", async () => {
  const { said, did, frame } = page("studio.example.ts.net");
  said[0]?.reply();
  await pass();
  for (let second = 1; second <= 60; second++) {
    await pass(1_000);
    // A turn's news, eight seconds late, for its first twenty seconds.
    if (second >= 8 && second <= 28) frame();
    // Each reply comes sixteen seconds after its check went.
    for (const each of said) if (Date.now() - each.at >= 16_000) each.reply();
  }
  expect(did.closed).toBe(0);
});

test("any frame keeps a socket whose check waits; fifteen seconds with nothing at all closes it", async () => {
  const { did, frame } = page("studio.example.ts.net");
  for (let second = 0; second < 30; second += 5) {
    await pass(5_000);
    frame();
  }
  expect(did.closed).toBe(0);
  await pass(TAILNET_PROBE_LIMIT_MS - 1);
  expect(did.closed).toBe(0);
  await pass(1);
  expect(did.closed).toBe(1);
});

test("a lost socket shows Reconnecting only once a second has passed, and not if the page loaded again first", async () => {
  const slow = page();
  slow.lost();
  await pass(RECONNECTING_AFTER_MS - 1);
  expect(slow.did.reconnecting).toEqual([]);
  await pass(1);
  expect(slow.did.reconnecting).toEqual([null]);

  const quick = page();
  quick.lost();
  await pass();
  quick.asked[0]?.answer(200);
  await pass();
  expect(quick.did.reloads).toBe(1);
});

test("Matter's quit is a lost socket like any other: the page waits for Matter to come back", async () => {
  const { asked, did, lost } = page();
  lost(QUITTING_CLOSE);
  await pass();
  expect(asked).toHaveLength(1);
  asked[0]?.fail();
  await pass(retryDelay(0, 0));
  expect(asked).toHaveLength(2);
  asked[1]?.answer(200);
  await pass();
  expect(did.reloads).toBe(1);
});

test("the document is asked again, backing off to the cap, and the page loads again only once it answered and the page shows", async () => {
  const { asked, did, lost } = page();
  lost();
  await pass();
  const waits: number[] = [];
  for (let failures = 0; failures < 8; failures++) {
    asked.at(-1)?.fail();
    await pass();
    const before = asked.length;
    let waited = 0;
    while (asked.length === before) {
      await pass(100);
      waited += 100;
    }
    waits.push(waited);
  }
  expect(waits).toEqual([500, 1000, 2000, 2500, 2500, 2500, 2500, 2500]);
  expect(Math.max(...waits)).toBe(RETRY_CAP_MS / 2);
  // A server that answers but fails is asked again too.
  asked.at(-1)?.answer(502);
  const before = asked.length;
  await pass(RETRY_CAP_MS / 2);
  expect(asked).toHaveLength(before + 1);
  expect(did.reloads).toBe(0);
  asked.at(-1)?.answer(200);
  await pass();
  expect(did.reloads).toBe(1);
});

test("a page that shows asks again at most every five seconds, however long Matter is away", () => {
  for (let failures = 0; failures < 40; failures++)
    expect(retryDelay(failures, 0.999999)).toBeLessThanOrEqual(5_000);
});

test("ten seconds without an answer, the line says what a person can check", async () => {
  // No ask is answered, as with Matter not running: each fails at its deadline.
  const { asked, did, lost } = page();
  lost();
  await pass(STILL_AWAY_AFTER_MS - 1);
  expect([did.reconnecting, asked.length > 1]).toEqual([[null], true]);
  await pass(1);
  expect(did.reconnecting).toEqual([null, "Check Matter is running with Remote access on."]);
});

test("an ask that never settles fails at its deadline, and the page asks again after its wait", async () => {
  const { asked, lost } = page();
  lost();
  await pass();
  await pass(ASK_LIMIT_MS - 1);
  expect(asked).toHaveLength(1);
  expect(asked[0]?.given.aborted).toBe(false);
  await pass(1);
  // Given up, it is ended: the next ask never runs beside it.
  expect(asked[0]?.given.aborted).toBe(true);
  await pass(retryDelay(0, 0) - 1);
  expect(asked).toHaveLength(1);
  await pass(1);
  expect(asked).toHaveLength(2);
  // The first answering now, too late, changes nothing.
  asked[0]?.answer(200);
  await pass();
  asked[1]?.answer(200);
  await pass();
});

test("hidden, the page asks nothing; an answer that came while it was hidden is asked again once it shows, before any reload", async () => {
  const { asked, did, lost } = page();
  show("hidden");
  lost();
  await pass(RETRY_CAP_MS * 4);
  expect(asked).toHaveLength(0);
  show("visible");
  expect(asked).toHaveLength(1);
  // Hidden while it asks: the answer it didn't see loads nothing.
  show("hidden");
  asked[0]?.answer(200);
  await pass(RETRY_CAP_MS * 4);
  expect(did.reloads).toBe(0);
  expect(asked).toHaveLength(1);
  show("visible");
  expect(asked).toHaveLength(2);
  expect(did.reloads).toBe(0);
  asked[1]?.answer(200);
  await pass();
  expect(did.reloads).toBe(1);
});

test("a page that hides while it waits to ask stops waiting, and asks at once as it shows", async () => {
  const { asked, lost } = page();
  lost();
  await pass();
  asked[0]?.fail();
  await pass();
  show("hidden");
  await pass(RETRY_CAP_MS * 4);
  expect(asked).toHaveLength(1);
  show("visible");
  expect(asked).toHaveLength(2);
});

test("the comeback is over before the page loads again: two events in one turn ask once and load once, and nothing shows after", async () => {
  const { asked, did, lost } = page();
  show("hidden");
  lost();
  await pass();
  show("visible");
  window.dispatchEvent(new Event("focus"));
  expect(asked).toHaveLength(1);
  asked[0]?.answer(200);
  await pass();
  window.dispatchEvent(new Event("focus"));
  show("hidden");
  show("visible");
  await pass(RETRY_CAP_MS * 4);
  expect(did).toMatchObject({ reloads: 1, reconnecting: [] });
  expect(asked).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("the unpaired close says so and asks nothing more; Matter's own 404 for the document says the device isn't paired, and a gateway's 404 is away, asked again", async () => {
  const unpaired = page();
  unpaired.lost(UNPAIRED_CLOSE);
  await pass(RETRY_CAP_MS * 4);
  expect(unpaired.did).toMatchObject({
    ended: ["This device was unpaired"],
    reconnecting: [],
    reloads: 0,
  });
  expect(unpaired.asked).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);

  // A 404 that isn't Matter's word, as a gateway answers in front of a Matter
  // that is quitting or starting: away, asked again, never unpaired.
  const quit = page();
  quit.lost();
  await pass();
  quit.asked[0]?.answer(404);
  await pass(RETRY_CAP_MS * 4);
  expect(quit.did.ended).toEqual([]);
  expect(quit.asked.length).toBeGreaterThan(1);

  const gone = page();
  gone.lost();
  await pass();
  gone.asked[0]?.answer(404, true);
  await pass(RETRY_CAP_MS * 4);
  expect(gone.did).toMatchObject({ ended: ["This device isn't paired with Matter"], reloads: 0 });
  expect(gone.asked).toHaveLength(1);
  show("hidden");
  show("visible");
  expect(gone.asked).toHaveLength(1);
});

test("hidden when lost, reconnecting notices wait until the page shows, and blur never cancels retry backoff", async () => {
  show("hidden");
  const { asked, did, lost } = page();
  lost();
  await pass(STILL_AWAY_AFTER_MS * 2);
  expect(asked).toHaveLength(0);
  expect(did.reconnecting).toEqual([]);
  // Showing starts asking and arms the notices from that point.
  show("visible");
  expect(asked).toHaveLength(1);
  asked[0]?.fail();
  await pass();
  window.dispatchEvent(new Event("blur"));
  expect(asked).toHaveLength(1);
  await pass(RECONNECTING_AFTER_MS);
  expect(did.reconnecting).toEqual([null]);
});
