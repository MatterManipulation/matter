// @vitest-environment jsdom

import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import {
  type LoadedUi,
  type LoadQuark,
  QuarkContribution,
  QuarkLoader,
  type Runtime,
  runs,
  showing,
} from "../src/renderer/quark-runtime.tsx";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import { runtimeAtom, runtimesAtom } from "../src/renderer/shell/runtimes.ts";
import type { QuarkClient, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { NotListed } from "../src/sdk/failures.ts";
import { serviceAddress } from "../src/sdk/routes.ts";
import { defineService } from "../src/sdk/service.ts";
import { useLive } from "../src/sdk/window/hooks.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const counter = defineService("workspace", {
  state: Schema.Struct({ n: Schema.Number }),
  bump: {},
});
const ADDRESS = serviceAddress("probe", { name: "workspace" });

/** Matter's channel to one quark, as main answers it: each watch starts
 * from a value of `{ n }`, or is lost while `refusing`; while `holding`, its
 * answer waits in `held` until the test lets it go, either way; and
 * `skip` sends the latest watch a frame out of its order, as a gap. */
function channel() {
  const listeners = new Set<Parameters<DesktopBridge["subscribeServices"]>[0]>();
  const subscriptions: string[] = [];
  const answers = { refusing: false, holding: false };
  const held: ((refuse: boolean) => void)[] = [];
  let n = 0;
  const send = (update: Parameters<Parameters<DesktopBridge["subscribeServices"]>[0]>[0]) => {
    for (const listener of [...listeners]) listener(update);
  };
  const bridge = desktopBridge({
    subscribeServices: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    watch: async (quarkId, _service, _member, watch) => {
      subscriptions.push(watch);
      void (async () => {
        const refuse = answers.holding
          ? await new Promise<boolean>((resolve) => held.push(resolve))
          : answers.refusing;
        await new Promise((resolve) => setImmediate(resolve));
        if (refuse) return send({ quarkId, watch, lost: { message: "Matter refused it" } });
        n += 1;
        send({ quarkId, watch, frame: { seq: 0, value: { n } } });
      })();
      return { ok: true };
    },
  });
  const skip = () => {
    const watch = subscriptions.at(-1);
    if (!watch) throw new Error("Nothing watched");
    send({ quarkId: "probe", watch, frame: { seq: 5, ops: [] } });
  };
  return { bridge, subscriptions, skip, answers, held };
}

const disposals: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const dispose of disposals.splice(0)) await dispose();
});

/** A quark window as Matter's page draws it, its loader and its view, over
 * `bridge`: its view draws its live count, and counts its mounts. */
async function windowOver(bridge: DesktopBridge) {
  let descriptor: QuarkDescriptor = {
    manifest: {
      id: "probe",
      title: "Probe",
      version: "1",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: "Probe",
      operations: [],
      window: { width: 400, height: 300 },
      views: ONE_SCREEN_VIEWS,
      services: { [ADDRESS]: {} },
    },
    installation: "probe",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: "/probe" },
    rendererUrl: "probe.js",
  };
  let mounts = 0;
  function View() {
    const { n } = useLive(counter.state);
    useEffect(() => {
      mounts++;
    }, []);
    return <p>{`n ${n}`}</p>;
  }
  const loadQuark: LoadQuark = async () => ({ default: oneScreen({ View }) });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  let runtime: Runtime | null = null;
  const onRuntime = (_id: string, next: Runtime | null) => {
    runtime = next;
  };
  const draw = () =>
    root.render(
      <>
        <QuarkLoader
          descriptor={descriptor as QuarkDescriptor & { rendererUrl: string }}
          bridge={bridge}
          loadQuark={loadQuark}
          onRuntime={onRuntime}
        />
        {runtime && (
          <QuarkContribution
            descriptor={descriptor}
            runtime={runtime}
            client={{} as QuarkClient}
            mode="view"
            window="probe-1"
            onRenderError={() => {}}
            onReload={() => {}}
            onShown={() => {}}
            away={false}
          />
        )}
      </>,
    );
  return {
    container,
    runtime: () => runtime,
    /** How many times its view mounted. */
    mounts: () => mounts,
    /** What the window shows once drawn again. */
    shows: async () => {
      await act(async () => draw());
      return container.textContent;
    },
    /** The quark as Matter reports it from now on. */
    report: (change: Partial<QuarkDescriptor>) => {
      descriptor = { ...descriptor, ...change } as QuarkDescriptor;
    },
    click: async (label: string) => {
      const button = [...container.querySelectorAll("button")].find(
        (each) => each.textContent === label,
      );
      await act(async () => button?.click());
    },
  };
}

test("a window whose state stops arriving shows that in its view's place with Reload window, which binds again and draws the view afresh", async () => {
  const { bridge, subscriptions, skip } = channel();
  const logged: string[] = [];
  bridge.quarkLogs.write = async (quark, line) => void logged.push(`${quark}: ${line}`);
  const drawn = await windowOver(bridge);
  await expect.poll(drawn.shows).toBe("n 1");
  expect(drawn.mounts()).toBe(1);

  await act(async () => skip());
  await expect.poll(drawn.shows).toBe("Probe stopped updatingReload window");
  const runtime = drawn.runtime();
  expect(runtime?.phase === "ready" && runtime).toMatchObject({
    lost: { cause: expect.any(String) },
  });
  // Its quark's log says so, on the quark's own computer's bridge.
  expect(logged).toEqual([
    `probe: Its windows stopped receiving its state: ${runtime?.phase === "ready" && runtime.lost?.cause}`,
  ]);

  await drawn.click("Reload window");
  await expect.poll(drawn.shows).toBe("n 2");
  expect(subscriptions).toHaveLength(2);
  expect(drawn.mounts()).toBe(2);
});

test("a Reload that fails leaves the binding lost, with why and Reload window", async () => {
  const { bridge, subscriptions, skip, answers } = channel();
  const drawn = await windowOver(bridge);
  await expect.poll(drawn.shows).toBe("n 1");
  await act(async () => skip());
  await expect.poll(drawn.shows).toBe("Probe stopped updatingReload window");
  answers.refusing = true;
  await drawn.click("Reload window");
  // The harness draws the window again only as it asks what it shows.
  await expect
    .poll(async () => {
      await drawn.shows();
      return subscriptions.length;
    })
    .toBe(2);
  await expect.poll(drawn.shows).toBe("Probe stopped updatingReload window");
  const runtime = drawn.runtime();
  expect(runtime?.phase === "ready" && runtime.lost?.cause).toContain("Matter refused it");
  answers.refusing = false;
  await drawn.click("Reload window");
  await expect.poll(drawn.shows).toBe("n 2");
});

test("a window binds again and draws its view afresh when its quark has started again, though Matter's report shows it ready throughout", async () => {
  const { bridge, subscriptions } = channel();
  const drawn = await windowOver(bridge);
  await expect.poll(drawn.shows).toBe("n 1");
  drawn.report({ run: 2 });
  // The one wait of a restart, as while the quark stopped and started.
  expect(await drawn.shows()).toBe("Starting Probe");
  await expect.poll(drawn.shows).toBe("n 2");
  expect(subscriptions).toHaveLength(2);
  expect(drawn.mounts()).toBe(2);
});

/** A settings page with a draft, drawn by Matter as `draw` reports the
 * quark and its UI; `asked` hears Start again and Ask Matter to fix it. */
function settingsPage() {
  function Page() {
    const [draft, setDraft] = useState("");
    return (
      <label>
        Key
        <input aria-label="Key" value={draft} onChange={(event) => setDraft(event.target.value)} />
      </label>
    );
  }
  const descriptor: QuarkDescriptor = {
    manifest: {
      id: "probe",
      title: "Probe",
      version: "1",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: "Probe",
      operations: [],
      settingsPages: [{ id: "key", title: "Key" }],
    },
    installation: "probe",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: "/probe" },
    rendererUrl: "probe.js",
  };
  const ui: LoadedUi = {
    url: "probe.js",
    module: { default: { settingsPages: { key: Page } } },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const asked: string[] = [];
  return {
    container,
    ui,
    asked,
    /** `updatable`: its marketplace offers an update. */
    draw: (change: Partial<QuarkDescriptor>, runtime: Runtime, { updatable = false } = {}) =>
      act(async () =>
        root.render(
          <QuarkContribution
            descriptor={{ ...descriptor, ...change }}
            runtime={runtime}
            client={{} as QuarkClient}
            mode="settings"
            page="key"
            onShown={() => {}}
            onStartAgain={(quark) => asked.push(`start ${quark}`)}
            onAskToFix={(problem) => asked.push(`fix: ${problem}`)}
            {...(updatable ? { onUpdate: (quark: string) => asked.push(`update ${quark}`) } : {})}
          />,
        ),
      ),
    input: () => container.querySelector<HTMLInputElement>('input[aria-label="Key"]'),
    button: (label: string) =>
      [...container.querySelectorAll("button")].find((each) => each.textContent === label),
  };
}

test("a failed quark's settings page says why in its place, with Start again and Ask Matter to fix it", async () => {
  const page = settingsPage();
  await page.draw(
    { status: "failed", error: "It ran out of memory." },
    {
      phase: "unavailable",
      ui: page.ui,
    },
  );
  expect(page.input()).toBeNull();
  expect(page.container.textContent).toContain("Probe is unavailable");
  expect(page.container.textContent).toContain("It ran out of memory.");
  await act(async () => page.button("Ask Matter to fix it")?.click());
  await act(async () => page.button("Start again")?.click());
  expect(page.asked).toEqual(["fix: Probe is unavailable: It ran out of memory.", "start probe"]);
  // Start again goes as the quark starts: the page around it keeps the focus.
  await page.draw({ status: "starting" }, { phase: "unavailable", ui: page.ui });
  expect(page.button("Start again")).toBeUndefined();
  expect(document.activeElement).toBe(page.container);
});

test("a marketplace quark Matter couldn't build again for being older offers its update, never Start again; a folder's starts again", async () => {
  const page = settingsPage();
  const needsUpdate = {
    status: "unavailable",
    error: "Needs an update for this Matter",
    rebuild: { failed: { code: "QUARK_NEEDS_UPDATE", message: "Needs an update for this Matter" } },
  } as const;
  const git = {
    kind: "git",
    url: "https://example.com/quarks.git",
    ref: "main",
    path: "probe",
    commit: "1".repeat(40),
    tree: "2".repeat(40),
  } as const;
  const unavailable: Runtime = { phase: "unavailable", ui: page.ui };
  await page.draw({ ...needsUpdate, source: git }, unavailable, { updatable: true });
  expect(page.container.textContent).toContain("Needs an update for this Matter");
  expect(page.button("Start again")).toBeUndefined();
  await act(async () => page.button("Update")?.click());
  expect(page.asked).toEqual(["update probe"]);
  // With no update yet, its maker has to bring it up to date.
  await page.draw({ ...needsUpdate, source: git }, unavailable);
  expect(page.button("Update")).toBeUndefined();
  expect(page.button("Start again")).toBeUndefined();
  expect(page.button("Ask Matter to fix it")).toBeUndefined();
  // A folder may have been brought up to date since: it starts again.
  await page.draw(needsUpdate, unavailable);
  expect(page.button("Ask Matter to fix it")).toBeDefined();
  await act(async () => page.button("Start again")?.click());
  expect(page.asked).toEqual(["update probe", "start probe"]);
});

test("a settings page waits while its quark stops, starts and binds, then draws afresh", async () => {
  const page = settingsPage();
  await page.draw({}, { phase: "ready", ui: page.ui, run: 1 });
  const input = page.input();
  if (!input) throw new Error("The settings page didn't draw");
  const type = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    type?.call(input, "secret-ish");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.draw({ status: "stopping" }, { phase: "ready", ui: page.ui, run: 1 });
  expect(page.input()).toBeNull();
  expect(page.container.querySelector('[role="status"]')?.textContent).toBe("Starting Probe");
  await page.draw({ status: "starting", run: 2 }, { phase: "loading", ui: page.ui });
  expect(page.input()).toBeNull();
  expect(page.container.querySelector('[role="status"]')?.textContent).toBe("Starting Probe");
  // Ready, its stop and start come in one report: the page waits for its binding to the new
  // run, and for its new build, in the same words.
  await page.draw({ run: 2 }, { phase: "ready", ui: page.ui, run: 1 });
  expect(page.input()).toBeNull();
  expect(page.container.querySelector('[role="status"]')?.textContent).toBe("Starting Probe");
  await page.draw({ run: 2, rendererUrl: "probe-2.js" }, { phase: "ready", ui: page.ui, run: 2 });
  expect(page.container.querySelector('[role="status"]')?.textContent).toBe("Starting Probe");
  await page.draw({ run: 2 }, { phase: "ready", ui: page.ui, run: 2 });
  expect(page.input()?.value).toBe("");
});

test("a settings page whose binding lost its state shows that with Reload window, which binds again", async () => {
  const page = settingsPage();
  let reloads = 0;
  const reconnect = () => void reloads++;
  await page.draw({}, { phase: "ready", ui: page.ui, run: 1, lost: { cause: "a gap", reconnect } });
  expect(page.input()).toBeNull();
  expect(page.container.textContent).toContain("Probe stopped updating");
  await act(async () => page.button("Reload window")?.click());
  expect(reloads).toBe(1);
});

test("a window whose view failed by reading what its quark lacks offers no Reload window; any other failed view does", () => {
  const registry = AtomRegistry.make({ initialValues: shellValues(desktopBridge()) });
  const ui = { url: "probe.js", module: { default: {} } };
  registry.set(runtimesAtom, { loaded: "probe", runtime: { phase: "ready", ui, run: 1 } });
  const quark = {
    manifest: { id: "probe", title: "Probe" },
    status: "ready",
    run: 1,
    rendererUrl: "probe.js",
  } as QuarkDescriptor;
  // As its boundary reports what the view threw, through to the card.
  const card = (error: Error) => {
    registry.set(runtimesAtom, { viewFailed: "probe", window: "quark:probe", at: null, error });
    return showing(quark, registry.get(runtimeAtom("probe")), {
      mode: "view",
      window: "quark:probe",
    });
  };
  expect(card(new Error("drew wrong"))).toMatchObject({ reload: "view" });
  const unlisted = card(new NotListed({ field: "settings", key: "compact" }));
  expect(unlisted).toMatchObject({ kind: "unavailable", broken: true });
  expect(unlisted).not.toHaveProperty("reload");
});

test("a window reaches its quark only once its binding is up for the run the quark is in", () => {
  const ui = {} as LoadedUi;
  const bound = (run: number, lost?: string): Runtime => ({
    phase: "ready",
    ui,
    run,
    ...(lost ? { lost: { cause: lost, reconnect: () => {} } } : {}),
  });
  expect(runs({ status: "ready", run: 2 }, bound(2))).toBe(true);
  // Matter says the quark started again before the window has bound to it.
  expect(runs({ status: "ready", run: 2 }, bound(1))).toBe(false);
  expect(runs({ status: "ready", run: 2 }, bound(2, "a gap"))).toBe(false);
  expect(runs({ status: "starting", run: 2 }, bound(2))).toBe(false);
});

test("a ready quark with no backend draws its view, and never reads as starting or failed", async () => {
  const descriptor: QuarkDescriptor & { rendererUrl: string } = {
    manifest: {
      id: "looks",
      title: "Looks",
      version: "1",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: "Looks",
      operations: [],
      window: { width: 400, height: 300 },
      views: ONE_SCREEN_VIEWS,
    },
    installation: "looks",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: "none",
    source: { kind: "folder", path: "/looks" },
    rendererUrl: "looks.js",
  };
  const loadQuark: LoadQuark = async () => ({
    default: oneScreen({ View: () => <p>Drawn with nothing running</p> }),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  let runtime: Runtime | null = null;
  const draw = () =>
    root.render(
      <>
        <QuarkLoader
          descriptor={descriptor}
          bridge={desktopBridge()}
          loadQuark={loadQuark}
          onRuntime={(_id, next) => {
            runtime = next;
          }}
        />
        {runtime && (
          <QuarkContribution
            descriptor={descriptor}
            runtime={runtime}
            client={{} as QuarkClient}
            mode="view"
            window="looks-1"
            onRenderError={() => {}}
            onReload={() => {}}
            onShown={() => {}}
            away={false}
          />
        )}
      </>,
    );
  await act(async () => draw());
  await act(async () => draw());
  expect(runs(descriptor, runtime ?? undefined)).toBe(true);
  expect(container.textContent).toBe("Drawn with nothing running");
});

test("a loader with sharedUi skips fetching its own code, keeps its port alive if the donor goes away (attaching its own styles), and ignores late sharedUi after own load", async () => {
  const { bridge, subscriptions } = channel();
  const baseDescriptor: QuarkDescriptor & { rendererUrl: string } = {
    manifest: {
      id: "probe",
      title: "Probe",
      version: "1",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: "Probe",
      operations: [],
      window: { width: 400, height: 300 },
      views: ONE_SCREEN_VIEWS,
      services: { [ADDRESS]: {} },
    },
    installation: "remote-probe",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "matter" },
    rendererUrl: "https://remote/probe.js",
    styleUrls: ["https://remote/probe.css"],
  };
  const shared = { default: oneScreen({ View: () => <p>Shared</p> }) };
  const own = { default: oneScreen({ View: () => <p>Own</p> }) };
  let loads = 0;
  const loadQuark: LoadQuark = async () => {
    loads += 1;
    return own;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  disposals.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  let runtime: Runtime | null = null;
  const current = () => runtime;
  const onRuntime = (_id: string, next: Runtime | null) => {
    runtime = next;
  };
  const render = (sharedUi?: typeof shared, descriptor = baseDescriptor) =>
    act(async () =>
      root.render(
        <QuarkLoader
          descriptor={descriptor}
          bridge={bridge}
          loadQuark={loadQuark}
          sharedUi={sharedUi}
          onRuntime={onRuntime}
        />,
      ),
    );

  // 1) Starting with sharedUi skips loadQuark and stylesheets, binding immediately.
  await render(shared);
  expect(loads).toBe(0);
  const first = current();
  expect(first?.phase).toBe("ready");
  expect(first?.phase === "ready" && first.ui.module).toBe(shared);
  const sharedPort = first?.phase === "ready" ? first.ui.port : undefined;
  expect(sharedPort).toBeDefined();
  expect(
    document.head.querySelector('link[data-matter-quark-style="https://remote/probe.css"]'),
  ).toBeNull();

  // 2) If the donor goes away (sharedUi clears), the borrowed module and port stay live without blanking,
  //    and the loader attaches its own stylesheet in the background.
  await render(undefined);
  expect(loads).toBe(0);
  const kept = current();
  expect(kept?.phase === "ready" && kept.ui.module).toBe(shared);
  expect(kept?.phase === "ready" && kept.ui.port).toBe(sharedPort);
  expect(
    document.head.querySelector('link[data-matter-quark-style="https://remote/probe.css"]'),
  ).not.toBeNull();

  // 3) Starting without sharedUi loads its own module; a later sharedUi does not replace it or churn its port.
  const secondDescriptor = {
    ...baseDescriptor,
    installation: "remote-probe-2",
    rendererUrl: "https://remote/probe-2.js",
    styleUrls: [],
  };
  await render(undefined, secondDescriptor);
  await expect.poll(() => loads).toBe(1);
  await expect
    .poll(() => {
      const now = current();
      return now?.phase === "ready" && now.ui.module === own;
    })
    .toBe(true);
  const loadedOwn = current();
  const ownPort = loadedOwn?.phase === "ready" ? loadedOwn.ui.port : undefined;
  expect(ownPort).toBeDefined();
  await render(shared, secondDescriptor);
  expect(loads).toBe(1);
  const after = current();
  expect(after?.phase === "ready" && after.ui.module).toBe(own);
  expect(after?.phase === "ready" && after.ui.port).toBe(ownPort);
  expect(subscriptions).toHaveLength(0);
});
