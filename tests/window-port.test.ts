import { expect, test } from "vitest";
import { didntAnswer, notSent } from "../src/renderer/reach.ts";
import { windowPort } from "../src/renderer/window-port.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import type { LiveUpdate } from "../src/sdk/live-frame.ts";
import { INTERRUPTED } from "../src/sdk/problems.ts";

/** Main as a window's port sees it: the subscriptions it opened, each by
 * the name the port gave it, and what it pushes. */
function main() {
  const listeners = new Set<(update: LiveUpdate) => void>();
  const watched: string[] = [];
  const unwatched: string[] = [];
  return {
    watched,
    unwatched,
    push: (update: LiveUpdate) => {
      for (const listener of listeners) listener(update);
    },
    bridge: {
      call: async () => ({ ok: true as const }),
      watch: async (_quark: string, _service: string, _member: string, watch: string) => {
        watched.push(watch);
        return { ok: true as const };
      },
      unwatch: async (_quark: string, watch: string) => {
        unwatched.push(watch);
      },
      subscribeServices: (listener: (update: LiveUpdate) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

/** Main, which sends `first` of each subscription before it answers for it:
 * a frame crosses as the quark writes it, a loss as it happens, and either
 * can reach the window ahead of the answer. */
function eagerMain(first: (watch: string) => LiveUpdate) {
  const all = main();
  return {
    ...all,
    bridge: {
      ...all.bridge,
      watch: async (quark: string, service: string, member: string, watch: string) => {
        const reply = await all.bridge.watch(quark, service, member, watch);
        all.push(first(watch));
        return reply;
      },
    },
  };
}

/** Until main's answers to what was asked have arrived. */
const answered = () => new Promise((resolve) => setImmediate(resolve));

/** What a port's state member hears. */
function reader() {
  const values: unknown[] = [];
  const lost: string[] = [];
  return {
    values,
    lost,
    listener: {
      value: (value: unknown) => values.push(value),
      lost: (failure: { message: string }) => lost.push(failure.message),
    },
  };
}

test("a frame out of order loses the state, unwatches it, and offers the Reload", async () => {
  const { bridge, push, watched, unwatched } = main();
  const reloads: string[] = [];
  const port = windowPort(bridge, "list", 1, (why) => reloads.push(why));
  const heard = reader();
  port.live("list", "state", heard.listener);
  await answered();
  const [watch = ""] = watched;
  push({ quarkId: "list", watch, frame: { seq: 0, value: { count: 0 } } });
  push({ quarkId: "list", watch, frame: { seq: 1, ops: [["s", ["count"], 1]] } });
  push({ quarkId: "list", watch, frame: { seq: 3, ops: [["s", ["count"], 3]] } });
  expect(heard.values).toEqual([{ count: 0 }, { count: 1 }]);
  expect(heard.lost).toHaveLength(1);
  expect(reloads).toHaveLength(1);
  await answered();
  expect(unwatched).toEqual([watch]);
  // Nothing of it arrives after.
  push({ quarkId: "list", watch, frame: { seq: 4, ops: [["s", ["count"], 4]] } });
  expect(heard.values).toHaveLength(2);
});

test("after Reload, the old binding's frames and its loss reach nothing of the new one", async () => {
  const { bridge, push, watched } = main();
  const old = windowPort(bridge, "list", 1, () => {});
  old.live("list", "state", reader().listener);
  await answered();
  old.dispose();
  const reloads: string[] = [];
  const port = windowPort(bridge, "list", 1, (why) => reloads.push(why));
  const heard = reader();
  port.live("list", "state", heard.listener);
  await answered();
  const [before = "", now = ""] = watched;
  expect(now).not.toBe(before);
  push({ quarkId: "list", watch: before, frame: { seq: 0, value: { count: 9 } } });
  push({ quarkId: "list", watch: before, lost: { message: "It stopped." } });
  push({ quarkId: "list", watch: now, frame: { seq: 0, value: { count: 1 } } });
  expect(heard.values).toEqual([{ count: 1 }]);
  expect(heard.lost).toEqual([]);
  expect(reloads).toEqual([]);
});

test("a subscription the quark ends is lost with the quark's words", async () => {
  const { bridge, push, watched } = main();
  const reloads: string[] = [];
  const port = windowPort(bridge, "list", 1, (why) => reloads.push(why));
  const heard = reader();
  port.live("list", "state", heard.listener);
  await answered();
  push({
    quarkId: "list",
    watch: watched[0] ?? "",
    lost: { code: "QUARK_NOT_RUNNING", message: "List stopped." },
  });
  expect(heard.lost).toEqual(["List stopped."]);
  expect(reloads).toEqual(["List stopped."]);
});

test("a subscription main refuses is lost with why and never ended there", async () => {
  const { bridge, unwatched } = main();
  const reloads: string[] = [];
  const refused = reader();
  windowPort(
    { ...bridge, watch: async () => ({ ok: false as const, error: { message: "Not running" } }) },
    "list",
    1,
    (why) => reloads.push(why),
  ).live("list", "state", refused.listener);
  await answered();
  expect([refused.lost, reloads]).toEqual([["Not running"], ["Not running"]]);
  expect(unwatched).toEqual([]);
});

test("a request main rejects loses the subscription with main's words", async () => {
  const { bridge } = main();
  const reloads: string[] = [];
  const heard = reader();
  windowPort(
    {
      ...bridge,
      watch: async () => {
        throw { matterFailure: true, code: "INVALID_INPUT", message: "Matter couldn't read that" };
      },
    },
    "list",
    1,
    (why) => reloads.push(why),
  ).live("list", "state", heard.listener);
  await answered();
  expect([heard.lost, reloads]).toEqual([
    ["Matter couldn't read that"],
    ["Matter couldn't read that"],
  ]);
});

test("a frame that reaches the window before main's answer is the state's first value, and the next follows it", async () => {
  const { bridge, push, watched } = eagerMain((watch) => ({
    quarkId: "list",
    watch,
    frame: { seq: 0, value: { count: 0 } },
  }));
  const reloads: string[] = [];
  const port = windowPort(bridge, "list", 1, (why) => reloads.push(why));
  const heard = reader();
  port.live("list", "state", heard.listener);
  await answered();
  expect(heard.values).toEqual([{ count: 0 }]);
  // The second frame is read against the first: with the first dropped, it
  // would arrive out of order and lose a state that is fine.
  push({
    quarkId: "list",
    watch: watched[0] ?? "",
    frame: { seq: 1, ops: [["s", ["count"], 1]] },
  });
  expect(heard.values).toEqual([{ count: 0 }, { count: 1 }]);
  expect([heard.lost, reloads]).toEqual([[], []]);
});

test("a loss that reaches the window before main's answer is heard, with the Reload", async () => {
  const { bridge } = eagerMain((watch) => ({
    quarkId: "list",
    watch,
    lost: { message: "List stopped." },
  }));
  const reloads: string[] = [];
  const port = windowPort(bridge, "list", 1, (why) => reloads.push(why));
  const heard = reader();
  port.live("list", "state", heard.listener);
  await answered();
  expect([heard.lost, reloads]).toEqual([["List stopped."], ["List stopped."]]);
});

test("an early frame of a watch closed before main answered reaches no one, and the next watch starts from its own", async () => {
  const { bridge, watched, unwatched } = eagerMain((watch) => ({
    quarkId: "list",
    watch,
    frame: { seq: 0, value: { count: watched.length } },
  }));
  const port = windowPort(bridge, "list", 1, () => {});
  const closed = reader();
  port.live("list", "state", closed.listener)();
  await answered();
  expect(closed.values).toEqual([]);
  expect(unwatched).toEqual(watched);
  const heard = reader();
  port.live("list", "state", heard.listener);
  await answered();
  expect(heard.values).toEqual([{ count: 2 }]);
});

test("a state is asked of main once for all who listen, and whoever comes later hears its value at once", async () => {
  const { bridge, push, watched } = main();
  const port = windowPort(bridge, "list", 1, () => {});
  const first = reader();
  const second = reader();
  port.live("list", "state", first.listener);
  port.live("list", "other", reader().listener);
  await answered();
  const [watch = ""] = watched;
  push({ quarkId: "list", watch, frame: { seq: 0, value: { count: 0 } } });
  port.live("list", "state", second.listener);
  expect(second.values).toEqual([{ count: 0 }]);
  push({
    quarkId: "list",
    watch,
    frame: { seq: 1, ops: [["s", ["count"], 1]] },
  });
  expect([first.values, second.values]).toEqual([
    [{ count: 0 }, { count: 1 }],
    [{ count: 0 }, { count: 1 }],
  ]);
  // One subscription per member, not per listener.
  expect(watched).toHaveLength(2);
});

test("with a pane mounted a state stays followed while no one listens, and the last pane's unmount ends it", async () => {
  const { bridge, push, watched, unwatched } = main();
  const port = windowPort(bridge, "list", 1, () => {});
  const unmount = [port.pane(), port.pane()];
  port.live("list", "state", reader().listener)();
  await answered();
  const [watch = ""] = watched;
  // Its frames are read with no one listening: who comes next hears the
  // value as it is then.
  push({ quarkId: "list", watch, frame: { seq: 0, value: { count: 0 } } });
  push({
    quarkId: "list",
    watch,
    frame: { seq: 1, ops: [["s", ["count"], 1]] },
  });
  const later = reader();
  port.live("list", "state", later.listener)();
  expect(later.values).toEqual([{ count: 1 }]);
  unmount[0]?.();
  await answered();
  expect([watched.length, unwatched]).toEqual([1, []]);
  unmount[1]?.();
  await answered();
  expect(unwatched).toEqual([watch]);
  // The next to listen starts a subscription of its own.
  port.live("list", "state", reader().listener);
  await answered();
  expect(watched).toHaveLength(2);
  expect(watched[1]).not.toBe(watch);
});

test("a state still listened to as the last pane unmounts is ended when its listener leaves", async () => {
  const { bridge, watched, unwatched } = main();
  const port = windowPort(bridge, "list", 1, () => {});
  const unmount = port.pane();
  const stop = port.live("list", "state", reader().listener);
  unmount();
  await answered();
  expect(unwatched).toEqual([]);
  stop();
  await answered();
  expect(unwatched).toEqual(watched);
});

test("a lost state is lost to whoever listens after, and nothing more is asked of main", async () => {
  const { bridge, push, watched, unwatched } = main();
  const reloads: string[] = [];
  const port = windowPort(bridge, "list", 1, (why) => reloads.push(why));
  const unmount = port.pane();
  const stop = port.live("list", "state", reader().listener);
  await answered();
  push({ quarkId: "list", watch: watched[0] ?? "", lost: { message: "List stopped." } });
  const later = reader();
  port.live("list", "state", later.listener)();
  expect(later.lost).toEqual(["List stopped."]);
  stop();
  unmount();
  await answered();
  // Main ended it already: the port asks nothing more of it.
  expect([watched.length, unwatched, reloads]).toEqual([1, [], ["List stopped."]]);
});

test("a port that is gone follows nothing more", async () => {
  const { bridge, watched } = main();
  const port = windowPort(bridge, "list", 1, () => {});
  port.dispose();
  port.live("list", "state", reader().listener);
  await answered();
  expect(watched).toEqual([]);
});

test("a refusal that comes for a state let go meanwhile is no one's loss", async () => {
  const { bridge } = main();
  const reloads: string[] = [];
  const heard = reader();
  windowPort(
    { ...bridge, watch: async () => ({ ok: false as const, error: { message: "Not running" } }) },
    "list",
    1,
    (why) => reloads.push(why),
  ).live("list", "state", heard.listener)();
  await answered();
  expect([heard.lost, reloads]).toEqual([[], []]);
});

test("a state the quark doesn't have is lost to its listeners alone: no Reload, and the port's other states go on", async () => {
  const { bridge, push, watched } = main();
  const reloads: string[] = [];
  const port = windowPort(bridge, "list", 1, (why) => reloads.push(why));
  const missing = reader();
  const other = reader();
  port.live("list", "missing", missing.listener);
  port.live("list", "state", other.listener);
  await answered();
  push({
    quarkId: "list",
    watch: watched[0] ?? "",
    lost: { code: "UNKNOWN_STATE", message: "The quark doesn't offer that data." },
  });
  push({ quarkId: "list", watch: watched[1] ?? "", frame: { seq: 0, value: { count: 0 } } });
  expect([missing.lost, reloads, other.values]).toEqual([
    ["The quark doesn't offer that data."],
    [],
    [{ count: 0 }],
  ]);
});

test("whoever waits on a state is told to read again at its first value, its loss, and when it is let go; not at a later value", async () => {
  const { bridge, push, watched } = main();
  const port = windowPort(bridge, "list", 1, () => {});
  let told = 0;
  const wait = () => void port.changed().then(() => told++);
  const unmount = port.pane();
  // A view read the state, found no value, and waits without listening.
  port.live("list", "state", reader().listener)();
  port.live("list", "other", reader().listener)();
  wait();
  await answered();
  const [state = "", other = ""] = watched;
  push({ quarkId: "list", watch: state, frame: { seq: 0, value: { count: 0 } } });
  await answered();
  expect(told).toBe(1);
  wait();
  push({
    quarkId: "list",
    watch: state,
    frame: { seq: 1, ops: [["s", ["count"], 1]] },
  });
  await answered();
  expect(told).toBe(1);
  push({ quarkId: "list", watch: other, lost: { message: "List stopped." } });
  await answered();
  expect(told).toBe(2);
  wait();
  unmount();
  await answered();
  expect(told).toBe(3);
});

test("a port that is gone sends no call, and ends at main the calls it had made", async () => {
  const { bridge } = main();
  const called: AbortSignal[] = [];
  let answer = (_reply: { ok: true }) => {};
  const port = windowPort(
    {
      ...bridge,
      call: (_quark, _call, signal) => {
        called.push(signal);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    },
    "list",
    7,
    () => {},
  );
  const going = port.call("list", "add", { text: "milk" }, new AbortController().signal);
  expect(called.map((signal) => signal.aborted)).toEqual([false]);
  port.dispose();
  expect(called.map((signal) => signal.aborted)).toEqual([true]);
  // A continuation of a view that left, a file picker's answer say.
  const late = await port.call("list", "add", { text: "eggs" }, new AbortController().signal);
  expect(late).toMatchObject({ ok: false, error: { code: "ABORTED" } });
  expect(called).toHaveLength(1);
  answer({ ok: true });
  expect(await going).toEqual({ ok: true });
});

test("what a port asks of main names the run it is bound to", async () => {
  const asked: unknown[] = [];
  const { bridge } = main();
  const port = windowPort(
    {
      ...bridge,
      call: async (_quark, call) => {
        asked.push(call.run);
        return { ok: true };
      },
      watch: async (_quark, _service, _member, _watch, run) => {
        asked.push(run);
        return { ok: true };
      },
    },
    "list",
    7,
    () => {},
  );
  port.live("list", "state", reader().listener);
  await port.call("list", "add", undefined, new AbortController().signal);
  expect(asked).toEqual([7, 7]);
});

test("a state with an input let go and read again at once reaches main as its end, then a new subscription", async () => {
  const { bridge } = main();
  const order: string[] = [];
  const port = windowPort(
    {
      ...bridge,
      watch: async (...args: Parameters<typeof bridge.watch>) => {
        order.push(`watch ${args[3]}`);
        return bridge.watch(...args);
      },
      unwatch: async (quark: string, watch: string) => {
        order.push(`unwatch ${watch}`);
        return bridge.unwatch(quark, watch);
      },
    },
    "devices",
    1,
    () => {},
  );
  const listener = { value: () => {}, lost: () => {} };
  const stop = port.live("devices", "log", listener, { id: "a" });
  await answered();
  stop();
  port.live("devices", "log", listener, { id: "a" });
  const [first, , second] = order.map((each) => each.split(" ")[1]);
  expect(order).toEqual([`watch ${first}`, `unwatch ${first}`, `watch ${second}`]);
});

test("a state with an input whose frame breaks before main answered is ended at main before it is asked for again", async () => {
  const { bridge, push } = main();
  const order: string[] = [];
  // Main answers the first watch only when the test says.
  let answer = () => {};
  const port = windowPort(
    {
      ...bridge,
      watch: (...args: Parameters<typeof bridge.watch>) => {
        order.push(`watch ${args[3]}`);
        if (order.length > 1) return bridge.watch(...args);
        return new Promise((resolve) => {
          answer = () => resolve(bridge.watch(...args));
        });
      },
      unwatch: async (quark: string, watch: string) => {
        order.push(`unwatch ${watch}`);
        return bridge.unwatch(quark, watch);
      },
    },
    "devices",
    1,
    () => {},
  );
  const heard = reader();
  port.live("devices", "log", heard.listener, { id: "a" });
  const first = order[0]?.split(" ")[1] ?? "";
  // A frame of it came, so main has it; this one is out of order.
  push({ quarkId: "devices", watch: first, frame: { seq: 2, value: { lines: [] } } });
  expect(heard.lost).toHaveLength(1);
  port.live("devices", "log", reader().listener, { id: "a" });
  answer();
  await answered();
  const second = order.at(-1)?.split(" ")[1];
  expect(order).toEqual([`watch ${first}`, `unwatch ${first}`, `watch ${second}`]);
});

test("main refusing a window's ends as Matter quits rejects nothing into the page: the watch and the call are gone either way", async () => {
  // A request after quit began answers ABORTED, which the preload hands the page as a rejection.
  const quit = { [IPC_FAILURE]: true, ...INTERRUPTED };
  const all = main();
  const bridge = {
    ...all.bridge,
    // Main's runtime is gone: what the port sends after fails.
    call: () => new Promise<never>(() => {}),
    unwatch: async () => Promise.reject(quit),
  };
  const unhandled: unknown[] = [];
  const heard = (reason: unknown) => void unhandled.push(reason);
  process.on("unhandledRejection", heard);
  try {
    const port = windowPort(bridge, "list", 1, () => {});
    port.live("list", "state", reader().listener);
    void port.call("list", "work", undefined, new AbortController().signal);
    await answered();
    port.dispose();
    await answered();
    await answered();
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", heard);
  }
});

test("its computer away and back, a port takes the new bridge: each state is followed anew from its first frame, its listeners keeping their last value, and nothing is lost meanwhile", async () => {
  const away = main();
  const reloads: string[] = [];
  const port = windowPort(away.bridge, "list", 1, (why) => reloads.push(why));
  const heard = reader();
  port.live("list", "state", heard.listener);
  await answered();
  const [first = ""] = away.watched;
  away.push({ quarkId: "list", watch: first, frame: { seq: 0, value: { count: 1 } } });
  // Away: what it asks is refused at once, its computer surely not reached;
  // a state read meanwhile waits for it, and nothing offers Reload.
  away.bridge.watch = async () => {
    throw { [IPC_FAILURE]: true, code: "COMPUTER_AWAY", message: "studio is away" };
  };
  const later = reader();
  port.live("list", "other", later.listener);
  await answered();
  expect(later.lost).toEqual([]);
  expect(reloads).toEqual([]);
  // Back over a new bridge: both followed there, under new names, the old
  // bridge's frames reaching nothing.
  const back = main();
  port.rebind(back.bridge);
  await answered();
  expect(back.watched).toHaveLength(2);
  expect(back.watched).not.toContain(first);
  expect(heard.values).toEqual([{ count: 1 }]);
  away.push({ quarkId: "list", watch: first, frame: { seq: 1, ops: [] } });
  const [state = "", other = ""] = back.watched;
  back.push({ quarkId: "list", watch: state, frame: { seq: 0, value: { count: 2 } } });
  back.push({ quarkId: "list", watch: other, frame: { seq: 0, value: "here" } });
  expect(heard.values).toEqual([{ count: 1 }, { count: 2 }]);
  expect(later.values).toEqual(["here"]);
  expect(heard.lost).toEqual([]);
  expect(reloads).toEqual([]);
});

test("a quark's call cut off with its computer's socket answers that computer's coded failure, never an object's text", async () => {
  const { bridge } = main();
  const port = windowPort(
    {
      ...bridge,
      call: async () => {
        throw didntAnswer({ id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e", name: "spark" });
      },
    },
    "code",
    1,
    () => {},
  );
  const answer = await port.call("threads", "send", {}, new AbortController().signal);
  expect(answer).toEqual({
    ok: false,
    error: {
      code: "COMPUTER_DIDNT_ANSWER",
      message: "spark didn't answer.",
      guidance: "Check there before sending again.",
      // The socket went after the call left: it may have run.
      detail: { mayHaveRun: true },
    },
  });
  port.dispose();
});

/** A bridge whose calls end only as the test says, each by the `n` it was sent with. */
function heldMain() {
  const sent: number[] = [];
  const calls = new Map<number, { answer(): void; fails(error: unknown): void }>();
  return {
    sent,
    ends: (n: number) => calls.get(n) as { answer(): void; fails(error: unknown): void },
    bridge: {
      ...main().bridge,
      call: (_quark: string, call: { input?: unknown }) =>
        new Promise<{ ok: true; value: number }>((resolve, reject) => {
          const { n } = call.input as { n: number };
          sent.push(n);
          calls.set(n, { answer: () => resolve({ ok: true, value: n }), fails: reject });
        }),
    },
  };
}
const NEVER_SENT = { ok: false, error: { code: "ABORTED", detail: { notNow: true } } };
const upTo = (n: number) => Array.from({ length: n }, (_, at) => at);

test("past 48 calls with main a port's calls wait on the page, go in the order made as others end, and are never sent once their caller or the port leaves", async () => {
  const { bridge, sent, ends } = heldMain();
  const port = windowPort(bridge, "list", 1, () => {});
  const leaves = new AbortController();
  const stays = new AbortController().signal;
  const call = (n: number, signal = stays) => port.call("list", "row", { n }, signal);
  const calls = upTo(53).map((n) => call(n, n === 49 ? leaves.signal : stays));
  expect(sent).toEqual(upTo(48));
  // One waiting whose caller leaves says it never ran, and takes no turn.
  leaves.abort();
  expect(await calls[49]).toMatchObject(NEVER_SENT);
  expect(await call(99, leaves.signal)).toMatchObject(NEVER_SENT);
  // An answer and a failure each let one more go, the oldest first.
  ends(3).answer();
  expect(await calls[3]).toEqual({ ok: true, value: 3 });
  ends(4).fails(new Error("broke"));
  expect(await calls[4]).toMatchObject({ ok: false, error: { message: "broke" } });
  await answered();
  expect(sent).toEqual([...upTo(48), 48, 50]);
  port.dispose();
  for (const n of [51, 52]) expect(await calls[n]).toMatchObject(NEVER_SENT);
  for (const n of sent) ends(n).answer();
  await answered();
  expect(sent).toEqual([...upTo(48), 48, 50]);
});

test("its computer's socket gone, each call waiting on a port is refused as one made while it is away, and none goes once it is back", async () => {
  const { bridge, sent, ends } = heldMain();
  const studio = { id: "studio", name: "studio" };
  let retired = false;
  const call: typeof bridge.call = (...args) =>
    retired ? Promise.reject(notSent(studio)) : bridge.call(...args);
  const port = windowPort({ ...bridge, call }, "list", 1, () => {});
  const calls = upTo(1_200).map((n) =>
    port.call("list", "row", { n }, new AbortController().signal),
  );
  // Under way as it went, it may have run; asked of it after, it surely didn't.
  retired = true;
  for (const n of sent) ends(n).fails(didntAnswer(studio));
  await answered();
  const back = heldMain();
  port.rebind(back.bridge);
  for (const call of calls.slice(48))
    expect(await call).toMatchObject({
      error: { code: "COMPUTER_AWAY", detail: { notNow: true } },
    });
  expect(back.sent).toEqual([]);
  port.dispose();
});
