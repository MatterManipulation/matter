import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { constants, runInNewContext } from "node:vm";

const fakeObserver = (observers) =>
  class {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {
      observers.add(this);
    }
    disconnect() {
      observers.delete(this);
    }
  };

function bridge(platform, initiallyOnline, startup = false) {
  const android = platform === "android";
  const file = android ? "android/src/main/assets/bridge.js" : "ios/bridge.js";
  const origin = android ? "https://matter.localhost" : "matter-phone://matter";
  const document = new EventTarget();
  const entry = new EventTarget();
  entry.src = 'data:text/javascript,throw new Error("Entry evaluation failed")';
  let entryParsed = false;
  const observers = new Set();
  document.querySelector = (selector) => {
    if (selector === "#root > .matter-startup") return startup;
    if (selector === 'script[type="module"][src]' && entryParsed) return entry;
    return null;
  };
  const requests = [];
  let initialRequest;
  const removeAnswer = { there: "unpaired" };
  const port = {
    postMessage(json) {
      const request = JSON.parse(json);
      requests.push(request);
      if (request.op === "network") initialRequest = request;
    },
  };
  const { promise: initial, resolve: finish } = Promise.withResolvers();
  const refresh = Promise.withResolvers();
  const window = new EventTarget();
  window.webkit = {
    messageHandlers: {
      matterPhone: {
        postMessage(request) {
          requests.push(request);
          if (request.op === "network") return initial;
          if (request.op === "refreshPage") return refresh.promise;
          if (request.op === "remove") return Promise.resolve({ value: removeAnswer });
          return Promise.resolve({ value: null });
        },
      },
    },
  };
  window.top = window;
  // As a WebView has it: there for a secure page, and refusing to be read.
  const refuses = () =>
    Promise.reject(new DOMException("Read permission denied.", "NotAllowedError"));
  const navigator = {
    clipboard: { read: refuses, readText: refuses },
    userActivation: { isActive: true },
  };
  const install = runInNewContext(
    readFileSync(new URL(file, import.meta.url), "utf8"),
    {
      Blob,
      ClipboardItem: class {
        constructor(kinds) {
          this.types = Object.keys(kinds);
          this.getType = async (type) => kinds[type];
        }
      },
      DOMException,
      document,
      location: { origin, pathname: "/" },
      MatterPort: port,
      MutationObserver: fakeObserver(observers),
      navigator,
      window,
    },
    { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
  );
  if (android) install({}, false, initiallyOnline);
  else install(origin, "", "", "/pairing/index.html", initiallyOnline);
  entryParsed = true;
  for (const observer of observers) observer.callback([], observer);
  if (android) document.dispatchEvent(new Event("DOMContentLoaded"));
  return {
    network: window.matterDevice.network,
    computers: window.matterDevice.computers,
    device: window.matterDevice,
    clipboard: navigator.clipboard,
    pressEnds() {
      navigator.userActivation.isActive = false;
    },
    answerClipboard(value) {
      const { id } = requests.findLast(({ op }) => op === "clipboard");
      port.onmessage({ data: JSON.stringify({ id, value }) });
    },
    requests,
    failEntry() {
      entry.dispatchEvent(new Event("error"));
    },
    async evaluateEntry() {
      entry.dispatchEvent(new Event("load"));
      await assert.rejects(import(entry.src), /Entry evaluation failed/);
      await new Promise(setImmediate);
    },
    rejectUnrelatedPromise() {
      window.dispatchEvent(new Event("unhandledrejection"));
    },
    throwUnrelatedError() {
      window.dispatchEvent(new Event("error"));
    },
    removeAnswer,
    answerRemove() {
      if (!android) return;
      const request = requests.findLast((each) => each.op === "remove");
      port.onmessage({ data: JSON.stringify({ id: request.id, value: removeAnswer }) });
    },
    finishRefresh() {
      const request = requests.at(-1);
      if (android) port.onmessage({ data: JSON.stringify({ id: request.id, value: null }) });
      else refresh.resolve({ value: null });
    },
    publish(online, moved = false) {
      if (android) port.onmessage({ data: JSON.stringify(moved ? { online, moved } : { online }) });
      else window.__matterPhoneNetwork(online, moved);
    },
    answerInitial(online) {
      if (android)
        port.onmessage({ data: JSON.stringify({ id: initialRequest.id, value: online }) });
      else finish({ value: online });
      return new Promise(setImmediate);
    },
  };
}

for (const platform of ["android", "ios"]) {
  test(`${platform} exposes its initial network and each change`, async () => {
    const { network, publish, answerInitial } = bridge(platform, true);
    const changes = [];
    const unsubscribe = network.onChange((online) => changes.push(online));
    assert.equal(network.online(), true);
    publish(false);
    await answerInitial(true);
    assert.equal(network.online(), false);
    publish(false);
    publish(true);
    assert.deepEqual(changes, [false, true]);
    unsubscribe();
    publish(false);
    assert.equal(network.online(), false);
    assert.deepEqual(changes, [false, true]);
  });

  test(`${platform} learns the current state when navigation missed a change`, async () => {
    const { network, answerInitial } = bridge(platform, true);
    const changes = [];
    network.onChange((online) => changes.push(online));
    await answerInitial(false);
    assert.equal(network.online(), false);
    assert.deepEqual(changes, [false]);
  });
}

for (const platform of ["android", "ios"]) {
  test(`${platform} resolves Remove with exactly what the app answered`, async () => {
    const { computers, requests, removeAnswer, answerRemove } = bridge(platform, true);
    const removed = computers.remove("studio");
    answerRemove();
    // The bridge runs in its own context, whose objects aren't this one's: compared as said.
    assert.equal(JSON.stringify(await removed), JSON.stringify(removeAnswer));
    assert.equal(requests.findLast((each) => each.op === "remove").computer, "studio");
  });
}

for (const platform of ["android", "ios"]) {
  test(`${platform} tells the page it went to another link with no loss between`, () => {
    const { network, publish } = bridge(platform, true);
    const changes = [];
    network.onChange((online) => changes.push(online));
    publish(true, true);
    publish(true);
    assert.deepEqual(changes, [true]);
  });
}

for (const platform of ["android", "ios"]) {
  test(`${platform} sends a fieldless refreshPage and waits for native completion`, async () => {
    const { computers, requests, finishRefresh } = bridge(platform, true);
    let completed = false;
    const first = computers.refresh();
    assert.equal(computers.refresh(), first);
    assert.equal(requests.filter(({ op }) => op === "refreshPage").length, 1);
    const result = first.then((value) => {
      completed = true;
      return value;
    });
    const { id: _id, ...request } = requests.at(-1);
    assert.deepEqual({ ...request }, { op: "refreshPage" });
    await Promise.resolve();
    assert.equal(completed, false);
    finishRefresh();
    assert.equal(await result, undefined);
  });

  test(`${platform} reports an error from the entry script while Matter is starting`, () => {
    const starting = bridge(platform, true, true);
    starting.failEntry();
    starting.failEntry();
    assert.equal(starting.requests.filter(({ op }) => op === "pageStartFailed").length, 1);
    const running = bridge(platform, true);
    running.failEntry();
    assert.equal(running.requests.at(-1).op, "network");
  });

  test(`${platform} reports an exception evaluating the entry module`, async () => {
    const starting = bridge(platform, true, true);
    await starting.evaluateEntry();
    assert.equal(starting.requests.at(-1).op, "pageStartFailed");
  });

  test(`${platform} leaves startup alone after an unrelated rejection or script error`, () => {
    const starting = bridge(platform, true, true);
    starting.rejectUnrelatedPromise();
    starting.throwUnrelatedError();
    assert.equal(starting.requests.at(-1).op, "network");
  });
}

test("android passes on whether Back would leave the app, each time the page says it", () => {
  const { device, requests } = bridge("android", true);
  device.backLeaves(true);
  device.backLeaves(false);
  assert.deepEqual(
    requests.filter(({ op }) => op === "backLeaves").map(({ leaves }) => leaves),
    [true, false],
  );
});

test("android reads the clipboard through the app, as text and as an item", async () => {
  const { clipboard, answerClipboard } = bridge("android", true);
  const text = clipboard.readText();
  answerClipboard("one\ntwo");
  assert.equal(await text, "one\ntwo");
  const items = clipboard.read();
  answerClipboard("one");
  const [item] = await items;
  assert.deepEqual([...item.types], ["text/plain"]);
  assert.equal(await (await item.getType("text/plain")).text(), "one");
});

test("android tells an empty clipboard from one the app keeps from the page", async () => {
  const { clipboard, answerClipboard } = bridge("android", true);
  const empty = clipboard.readText();
  answerClipboard("");
  assert.equal(await empty, "");
  const none = clipboard.read();
  answerClipboard("");
  assert.equal((await none).length, 0);
  for (const read of [clipboard.readText, clipboard.read]) {
    const refused = read();
    answerClipboard(null);
    await assert.rejects(refused, { name: "NotAllowedError" });
  }
});

test("android asks for the clipboard only at a press", async () => {
  const { clipboard, pressEnds, requests } = bridge("android", true);
  pressEnds();
  for (const read of [clipboard.readText, clipboard.read]) {
    const refused = assert.rejects(read(), { name: "NotAllowedError" });
    assert.equal(requests.filter(({ op }) => op === "clipboard").length, 0);
    await refused;
  }
});

for (const platform of ["android", "ios"]) {
  test(`${platform} passes on whether a view has its whole page bare`, () => {
    const { device, requests } = bridge(platform, true);
    device.bare(true);
    device.bare(false);
    assert.deepEqual(
      requests.filter(({ op }) => op === "bare").map(({ on }) => on),
      [true, false],
    );
  });
}

test("the pairing screen preserves failure state across paste -> Back and falls back on unknown codes", async () => {
  const nodes = new Map();
  const node = (key) => {
    if (!nodes.has(key)) {
      nodes.set(key, {
        dataset: {},
        querySelector: node,
        addEventListener() {},
        toggleAttribute() {},
        setAttribute() {},
        focus() {},
        hasAttribute() {
          return false;
        },
      });
    }
    return nodes.get(key);
  };
  const document = {
    getElementById: node,
    querySelector: node,
    documentElement: node("root"),
  };
  let renderFn;
  const window = {
    matterPairingScreen: {
      start: async (render) => {
        renderFn = render;
        return {
          state: "pair",
          failure: { code: "COMPUTER_UNREACHABLE", computer: "Studio" },
          retry: true,
          pasteBack: true,
        };
      },
    },
  };
  runInNewContext(readFileSync(new URL("pairing/pairing.js", import.meta.url), "utf8"), {
    document,
    window,
  });
  await new Promise(setImmediate);
  const initialSaid = node("said").textContent;
  assert.match(initialSaid, /Studio/);
  assert.equal(node("retry").hidden, false);
  // Navigate to paste and Back: failure and retry button stay intact.
  node("paste").onclick();
  assert.equal(node("paste-form").hidden, false);
  assert.equal(window.matterPairingBack(), true);
  assert.equal(node("said").textContent, initialSaid);
  assert.equal(node("retry").hidden, false);
  // Unknown error code falls back instead of throwing.
  renderFn({ state: "pair", failure: { code: "FUTURE_ERROR_CODE" } });
  assert.equal(node("said").textContent, "Something went wrong. Try again.");
});

test("android sets --matter-inset-* for opted-in pages and omits them for older pages", async () => {
  const run = (pairingScreen, initialInsets, hasRootAtStart = true) => {
    const props = new Map();
    const root = {
      style: {
        setProperty: (name, value) => props.set(name, value),
        removeProperty: (name) => props.delete(name),
      },
    };
    const document = new EventTarget();
    if (hasRootAtStart) document.documentElement = root;
    const observers = new Set();
    document.querySelector = () => null;
    const requests = [];
    const port = {
      postMessage(json) {
        requests.push(JSON.parse(json));
      },
    };
    const window = new EventTarget();
    window.top = window;
    window.innerHeight = 800;
    const install = runInNewContext(
      readFileSync(new URL("android/src/main/assets/bridge.js", import.meta.url), "utf8"),
      {
        document,
        location: {
          origin: "https://matter.localhost",
          pathname: pairingScreen ? "/.phone/index.html" : "/",
        },
        MatterPort: port,
        MutationObserver: fakeObserver(observers),
        navigator: {},
        window,
      },
      { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
    );
    install({}, pairingScreen, true, initialInsets);
    return {
      props,
      requests,
      attachRoot() {
        document.documentElement = root;
        for (const observer of [...observers]) observer.callback([], observer);
      },
      load() {
        document.dispatchEvent(new Event("DOMContentLoaded"));
      },
      push(insets, height = 800) {
        port.onmessage({ data: JSON.stringify({ insets, height }) });
      },
      size(height) {
        window.innerHeight = height;
        window.dispatchEvent(new Event("resize"));
      },
      answerInsets(insets) {
        const req = requests.find(({ op }) => op === "insets");
        assert.ok(req, "expected an insets sync request");
        port.onmessage({ data: JSON.stringify({ id: req.id, value: insets }) });
        return new Promise(setImmediate);
      },
    };
  };

  // New app / old page: app pads bars natively and sends null insets; no CSS variables are set.
  const oldPage = run(false, null, true);
  assert.equal(oldPage.props.size, 0);
  oldPage.load();
  await oldPage.answerInsets(null);
  assert.equal(oldPage.props.size, 0);

  // New app / new page: document-start insets apply once <html> exists, and sync on load.
  const newPage = run(false, { top: 26, right: 0, bottom: 48, left: 0 }, false);
  assert.equal(newPage.props.size, 0);
  newPage.attachRoot();
  assert.deepEqual(Object.fromEntries(newPage.props), {
    "--matter-inset-top": "26px",
    "--matter-inset-right": "0px",
    "--matter-inset-bottom": "48px",
    "--matter-inset-left": "0px",
  });
  newPage.load();
  await newPage.answerInsets({ top: 24, right: 48, bottom: 0, left: 26 });
  assert.deepEqual(Object.fromEntries(newPage.props), {
    "--matter-inset-top": "24px",
    "--matter-inset-right": "48px",
    "--matter-inset-bottom": "0px",
    "--matter-inset-left": "26px",
  });

  // A null push hands the bars back to the app.
  newPage.push(null);
  assert.equal(newPage.props.size, 0);

  // A live push updates immediately and is not overwritten by a late initial sync.
  const raced = run(false, { top: 0, right: 0, bottom: 0, left: 0 }, true);
  raced.load();
  raced.push({ top: 26, right: 0, bottom: 0, left: 0 });
  await raced.answerInsets({ top: 26, right: 0, bottom: 48, left: 0 });
  assert.equal(raced.props.get("--matter-inset-bottom"), "0px");

  // Insets that go with another height, as a keyboard's, wait for the page to have it.
  const keyboard = run(false, { top: 26, right: 0, bottom: 48, left: 0 }, true);
  keyboard.push({ top: 26, right: 0, bottom: 0, left: 0 }, 499.6);
  assert.equal(keyboard.props.get("--matter-inset-bottom"), "48px");
  keyboard.size(499);
  assert.equal(keyboard.props.get("--matter-inset-bottom"), "0px");
  // Called off before the page had it: only the last ones count.
  keyboard.push({ top: 26, right: 0, bottom: 48, left: 0 }, 800);
  keyboard.push({ top: 26, right: 0, bottom: 7, left: 0 }, 499);
  keyboard.size(800);
  assert.equal(keyboard.props.get("--matter-inset-bottom"), "7px");

  // Pairing screen always receives initial insets and live updates.
  const pairing = run(true, { top: 26, right: 0, bottom: 48, left: 0 }, true);
  assert.equal(pairing.props.get("--matter-inset-bottom"), "48px");
  pairing.push({ top: 24, right: 26, bottom: 0, left: 48 });
  assert.deepEqual(Object.fromEntries(pairing.props), {
    "--matter-inset-top": "24px",
    "--matter-inset-right": "26px",
    "--matter-inset-bottom": "0px",
    "--matter-inset-left": "48px",
  });
});
