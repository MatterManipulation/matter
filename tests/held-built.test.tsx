// @vitest-environment jsdom
// What Matter's page says to a quark's code across its bundle's edge, read
// by quarks really built: a held thing answers for the computer it lives on
// (`useComputer`, `useHere`), has no place of its holder's to move or name,
// and a window reading everywhere marks its own computer's entry (`own`),
// draws each computer's block in that computer's scope (`OnEach`), and a save
// sent on another computer's run outlives the part that sent it
// (`useLastingCall`). Each fixture's
// `ui.js` bundles its own `@matter/sdk/window`, as an installed quark's does,
// and shares only what the page shares with every quark.

import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { useAtomValue } from "@effect/atom-react/Hooks";
import { type QuarkPeers, type QuarkRuns, QuarkRunsContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Computer } from "../src/contract/computers.ts";
import type { Device } from "../src/renderer/bridges.ts";
import { ComputerScope } from "../src/renderer/ComputerScope.tsx";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { QuarkWindowView } from "../src/renderer/QuarkWindowView.tsx";
import { onOf, peerRuns, quarkPeers } from "../src/renderer/quark-peers.ts";
import { quarkRuns } from "../src/renderer/quark-runs.ts";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import { quarksOfAtom } from "../src/renderer/shell/matter-state.ts";
import { connectionsAtom, deviceAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { QuarkGluon } from "../src/renderer/ViewSlot.tsx";
import type { RunPort } from "../src/renderer/window-port.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import type {
  MatterState,
  QuarkClient,
  QuarkDescriptor,
  QuarkUiModule,
} from "../src/sdk/contracts.ts";
import { defineService } from "../src/sdk/service.ts";
import { internalPortOf, testWindowPort } from "../src/testing/window-port.ts";
import type { WindowLocation } from "../src/ui/window-location.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { answering, pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { HERE } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const ignore = () => {};

/** A fixture quark built as Matter builds an installed one: its module, and
 * the manifest its package says. */
type Built = { module: QuarkUiModule; manifest: QuarkDescriptor["manifest"] };
let built: { terminal: Built; code: Built };

async function build(name: "terminal" | "code"): Promise<Built> {
  // Inside Matter's checkout, so the page's shared modules are the ones its
  // tests load, one copy each, as Matter's import map serves them.
  await mkdir(resolve("artifacts"), { recursive: true });
  const root = await mkdtemp(join(resolve("artifacts"), `held-built-${name}-`));
  folders.push(root);
  const directory = join(root, "source");
  const output = join(root, "package");
  await cp(resolve("tests/fixtures/held-built", name), directory, { recursive: true });
  // Built in a process of its own, as a page never builds: esbuild refuses
  // jsdom's realm, whose bytes aren't Node's.
  await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const Effect = await import("effect/Effect");
      const { linkKit } = await import(${JSON.stringify(resolve("src/sdk/build/links.ts"))});
      const { buildQuarkPackage } = await import(${JSON.stringify(resolve("src/sdk/build/quark-build.ts"))});
      const [directory, output, kit] = process.argv.slice(1);
      await Effect.runPromise(linkKit(directory, kit));
      await Effect.runPromise(buildQuarkPackage({ directory, output }));`,
      directory,
      output,
      resolve("node_modules"),
    ],
    { cwd: resolve(".") },
  );
  const module = (await import(
    /* @vite-ignore */ pathToFileURL(join(output, QUARK_PACKAGE.renderer)).href
  )) as QuarkUiModule;
  const { id, title, version, kit, description, window, views, gluons } = JSON.parse(
    await readFile(join(output, "quark.json"), "utf8"),
  );
  return {
    module,
    manifest: {
      id,
      title,
      version,
      kit,
      description,
      window,
      views,
      gluons,
      icon: "icon.svg",
      operations: [],
    },
  };
}

/** The fixtures' folders, built once for every test here. */
const folders: string[] = [];
beforeAll(async () => {
  built = { terminal: await build("terminal"), code: await build("code") };
});
afterAll(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

const installed = (of: Built, installation: string): QuarkDescriptor => ({
  manifest: of.manifest,
  installation,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  // One commit on every computer: the same source.
  source: {
    kind: "git",
    url: `https://example.org/${of.manifest.id}.git`,
    ref: "main",
    commit: "a".repeat(40),
    tree: "b".repeat(40),
  },
  rendererUrl: "ui.js",
});
/** A computer's Matter running Terminal and Code, as `name`. */
const matterOf = (
  name: "mac" | "studio",
  computer: Computer = { id: HERE, name: "mac", icon: "desktop" },
) => {
  const state: MatterState = {
    quarks: [installed(built.terminal, `terminal-${name}`), installed(built.code, `code-${name}`)],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  return desktopBridge({ computer, state: async () => state });
};
const studioOf = (): Connection => {
  const matter = matterOf("studio", { id: STUDIO, name: "studio", icon: "desktop" });
  return {
    computer: matter.computer,
    matter,
    agent: undefined,
    base: `/computers/${STUDIO}`,
    state: { kind: "live" },
  };
};
const terminals = defineService("terminals", {
  names: Schema.Array(Schema.String),
  save: { input: { edits: Schema.Finite }, output: Schema.Struct({ saved: Schema.Finite }) },
});

/** A run's port, whose `names` state is `names`. */
const portOf = (names: readonly string[]): RunPort => {
  const run = testWindowPort();
  run.set(terminals.names, names);
  // Matter's port says nothing of its computer: its window does.
  const { live, changed, call } = internalPortOf(run);
  return { live, changed, call, pane: () => ignore } as unknown as RunPort;
};
const ready = (of: Built, url: string, port: RunPort): Runtime => ({
  phase: "ready",
  run: 1,
  ui: { url, module: of.module, port },
});

/** `connection`'s quarks as the page holds them, ready, for `draw`. */
function OnComputer({
  connection,
  draw,
}: {
  connection: Connection;
  draw: (
    quarks: { terminal: QuarkDescriptor; code: QuarkDescriptor },
    runtimes: Record<string, Runtime>,
  ) => ReactNode;
}) {
  const device = useAtomValue(deviceAtom) as Device;
  const { here } = useAtomValue(connectionsAtom);
  const quarks = useAtomValue(quarksOfAtom(connection.computer.id));
  const terminal = quarks.find((quark) => quark.manifest.id === "terminal");
  const code = quarks.find((quark) => quark.manifest.id === "code");
  if (!terminal || !code) return null;
  const runtimes = {
    [terminal.installation]: ready(built.terminal, terminal.rendererUrl ?? "", portOf([])),
    [code.installation]: ready(built.code, code.rendererUrl ?? "", portOf([])),
  };
  return (
    <ComputerScope
      device={device}
      connection={connection}
      here={connection === here}
      runtimes={runtimes}
      client={() => ({}) as QuarkClient}
      open={ignore}
    >
      {draw({ terminal, code }, runtimes)}
    </ComputerScope>
  );
}

/** The terminal `t1` held in a conversation of `connection`'s computer. */
const conversationOn = (connection: Connection) => (
  <OnComputer
    connection={connection}
    draw={({ terminal }) => (
      <QuarkGluon
        gluon={{
          quark: { id: "terminal", installation: terminal.installation, title: "Terminal" },
          kind: "terminal",
          id: "t1",
          title: "Shell",
        }}
      />
    )}
  />
);

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const drawn = async (page: ReactNode) => {
  await act(async () => root.render(page));
  await act(async () => {});
  await act(async () => {});
};
const text = (selector: string) => container.querySelector(selector)?.textContent;
const press = (words: string) =>
  act(async () =>
    [...container.querySelectorAll("button")].find((each) => each.textContent === words)?.click(),
  );

test("a built terminal held in a conversation names its computer, and is at it only in that computer's own window", async () => {
  const studio = studioOf();
  const reached = { ...studio.computer, origin: "https://studio.example.ts.net:4000" };
  const phone = phoneDevice(scriptedPhone([answering(reached)]).bridge, pageStorage());
  await drawn(
    <ShellAtoms device={phone} held={connections(null, [studio])}>
      {conversationOn(studio)}
    </ShellAtoms>,
  );
  expect(text(".held-here")).toBe("not here");
  expect(text(".held-computer")).toBe("studio");
  // The computer's installation, for the page's life (`onOf`).
  expect(text(".held-on")).toBe(`${STUDIO}/terminal-studio`);
  await act(async () => root.unmount());
  root = createRoot(container);
  await drawn(
    <ShellAtoms bridge={matterOf("mac")} elsewhere={[studio]}>
      <OwnConversation />
    </ShellAtoms>,
  );
  expect(text(".held-here")).toBe("here");
  expect(text(".held-computer")).toBe("mac");
});

/** The conversation of the page's own computer. */
function OwnConversation() {
  const { here } = useAtomValue(connectionsAtom);
  return here ? conversationOn(here) : null;
}

test("in a built window of another computer's, a built terminal and the window's own gluon are held: not here, with no place to move or name", async () => {
  const studio = studioOf();
  const moved: WindowLocation[] = [];
  const named: (string | null)[] = [];
  await drawn(
    <ShellAtoms bridge={matterOf("mac")} elsewhere={[studio]}>
      <OnComputer
        connection={studio}
        draw={({ terminal, code }, runtimes) => (
          <QuarkWindowView
            id="quark:code"
            quark={code}
            runtime={runtimes[code.installation]}
            client={{} as QuarkClient}
            location={{ view: "thread", params: { terminal: terminal.installation } }}
            navigate={(_id, next) => void moved.push(next)}
            open={ignore}
            peers={{
              owner: {
                on: onOf(STUDIO, code.installation),
                computer: STUDIO,
                name: "studio",
                icon: "desktop",
                installation: code.installation,
                here: false,
              },
              all: [],
              unreached: [],
              opensEmpty: () => true,
              reading: () => ignore,
              say: ignore,
            }}
            readsEverywhere={false}
            close={ignore}
            name={(_id, given) => void named.push(given)}
            drawn={() => ignore}
            onViewFailure={ignore}
            onAskToFix={ignore}
            onStartAgain={ignore}
          />
        )}
      />
    </ShellAtoms>,
  );
  expect(text(".held-here")).toBe("not here");
  expect(text(".held-computer")).toBe("studio");
  await press("Go to t1");
  expect(text(".held-tried")).toBe("refused");
  await press("Go from p1");
  expect(text(".pinned-tried")).toBe("refused");
  expect(moved).toEqual([]);
  expect(named).not.toContain("Held t1");
});

test("a built window reading everywhere marks the window's own computer's entry, whatever comes first, and draws each computer's under its name, read there", async () => {
  const studio = studioOf();
  await drawn(
    <ShellAtoms bridge={matterOf("mac")} elsewhere={[studio]}>
      <BothTerminals />
    </ShellAtoms>,
  );
  // In the page's order of computers (its own, the Mac, first), whichever the window is on.
  expect(text(".terminals-everywhere")).toBe("mac, studio (own)");
  // An `on` no computer here holds: the line in its place, the window still drawn.
  expect(text(".terminals-gone")).toBe("Can't reach its computer now.");
  expect([...container.querySelectorAll("h2")].map((each) => each.textContent)).toEqual([
    "mac",
    "studio",
  ]);
  expect([...container.querySelectorAll(".terminals-of")].map((each) => each.textContent)).toEqual([
    "mac: m1 at mac",
    "studio: s1 at studio",
  ]);
});

/** Terminal's window on the Studio, with the Mac's Terminal at its source too. */
function BothTerminals() {
  const held = useAtomValue(connectionsAtom);
  const mac = useAtomValue(quarksOfAtom(held.here?.computer.id ?? ""));
  const there = useAtomValue(quarksOfAtom(STUDIO));
  const own = there.find((quark) => quark.manifest.id === "terminal");
  const other = mac.find((quark) => quark.manifest.id === "terminal");
  const studioConnection = held.all.find((each) => each.computer.id === STUDIO);
  if (!own || !other || !studioConnection) return null;
  const runtimes = {
    [own.installation]: ready(built.terminal, own.rendererUrl ?? "", portOf(["s1"])),
    [other.installation]: ready(built.terminal, other.rendererUrl ?? "", portOf(["m1"])),
  };
  const runs = peerRuns(own, [own, other], runtimes, held, () => false);
  const peers = quarkPeers(
    { quark: own, connection: studioConnection },
    runs,
    {
      navigate: ignore,
      open: ignore,
      scope: (_connection, children) => children,
      hold: () => ignore,
      here: () => false,
      reading: () => ignore,
      say: ignore,
    },
    true,
    [],
  );
  return (
    <QuarkWindowView
      id="quark:terminal"
      quark={own}
      runtime={runtimes[own.installation]}
      client={{} as QuarkClient}
      location={{ view: "terminals", params: {} }}
      navigate={ignore}
      open={ignore}
      peers={peers}
      readsEverywhere
      close={ignore}
      name={ignore}
      drawn={() => ignore}
      onViewFailure={ignore}
      onAskToFix={ignore}
      onStartAgain={ignore}
    />
  );
}

test("a built window's save on another computer's quark outlives the part that sent it, waits while the page has no run of it, and lands on that computer's run", async () => {
  const studio = studioOf();
  const mac = testWindowPort();
  mac.set(terminals.names, ["m1"]);
  const there = testWindowPort();
  there.on(terminals.save, () => ({ saved: 3 }));
  there.set(terminals.names, ["s1"]);
  const release = there.hold(terminals.save);
  const page = { away: true, heard: new Set<() => void>() };
  await drawn(
    <ShellAtoms bridge={matterOf("mac")} elsewhere={[studio]}>
      <MacTerminals mac={internalPortOf(mac)} studio={internalPortOf(there)} page={page} />
    </ShellAtoms>,
  );
  expect(text(".terminals-everywhere")).toBe("mac (own), studio");
  await press("Save on studio");
  // Its part gone, and nothing sent while the page has no run of the Studio's.
  expect(container.querySelector(".saver")).toBeNull();
  expect(there.calls).toEqual([]);
  page.away = false;
  await act(async () => {
    for (const hear of [...page.heard]) hear();
  });
  expect(there.calls).toEqual([{ service: "terminals", member: "save", input: { edits: 3 } }]);
  expect(text(".terminals-saved")).toBe("");
  await act(async () => release());
  expect(text(".terminals-saved")).toBe("saved 3");
  expect(mac.calls).toEqual([]);
});

test("a built window reads whether its own computer is reached and which aren't, from the page's own parts", async () => {
  const studio = studioOf();
  const mac = testWindowPort();
  mac.set(terminals.names, ["m1"]);
  const there = testWindowPort();
  there.set(terminals.names, ["s1"]);
  const page = { away: false, heard: new Set<() => void>() };
  const draw = (now: Parameters<typeof MacTerminals>[0]["page"]) =>
    drawn(
      <ShellAtoms bridge={matterOf("mac")} elsewhere={[studio]}>
        <MacTerminals mac={internalPortOf(mac)} studio={internalPortOf(there)} page={now} />
      </ShellAtoms>,
    );
  await draw(page);
  expect(text(".terminals-reached")).toBe("true");
  expect(text(".terminals-unreached")).toBe("");
  // The Mac away: its run waits, and Matter's line names it.
  await draw({
    ...page,
    ownAway: true,
    unreached: [{ on: onOf(HERE, "terminal-mac"), name: "mac" }],
  });
  await act(async () => {
    for (const hear of [...page.heard]) hear();
  });
  expect(text(".terminals-reached")).toBe("false");
  expect(text(".terminals-unreached")).toBe("mac");
});

/** Terminal's window on the page's own computer (the Mac), with the Studio's
 * Terminal at its source too, each run on the port given, and the page's
 * runs (`quarkRuns`), which have none of the Studio's while `page.away`. */
function MacTerminals({
  mac,
  studio,
  page,
}: {
  mac: unknown;
  studio: unknown;
  page: {
    away: boolean;
    heard: Set<() => void>;
    /** The Mac's own run waiting too, as its computer away has it. */
    ownAway?: boolean;
    /** What Matter's line over the window names. */
    unreached?: QuarkPeers["unreached"];
  };
}) {
  const held = useAtomValue(connectionsAtom);
  const here = held.here;
  const own = useAtomValue(quarksOfAtom(here?.computer.id ?? "")).find(
    (quark) => quark.manifest.id === "terminal",
  );
  const other = useAtomValue(quarksOfAtom(STUDIO)).find(
    (quark) => quark.manifest.id === "terminal",
  );
  if (!here || !own || !other) return null;
  const port = (of: unknown) => ({ ...(of as RunPort), pane: () => ignore }) as RunPort;
  const runtimes = {
    [own.installation]: ready(built.terminal, own.rendererUrl ?? "", port(mac)),
    [other.installation]: ready(built.terminal, other.rendererUrl ?? "", port(studio)),
  };
  const peers = quarkPeers(
    { quark: own, connection: here },
    peerRuns(own, [own, other], runtimes, held, () => false),
    {
      navigate: ignore,
      open: ignore,
      scope: (_connection, children) => children,
      hold: () => ignore,
      here: (connection) => connection === here,
      reading: () => ignore,
      say: ignore,
    },
    true,
    page.unreached ?? [],
  );
  const said = new Map([
    [here.computer.id, [own]],
    [STUDIO, [other]],
  ]);
  const { runs } = quarkRuns(() => ({ held, said, runtimes }));
  const pageRuns: QuarkRuns = {
    ...runs,
    runOf: (on) => {
      const now = runs.runOf(on);
      const waits =
        (page.away && on === onOf(STUDIO, other.installation)) ||
        (page.ownAway === true && on === onOf(here.computer.id, own.installation));
      return waits && now.kind === "reached" ? { kind: "waiting", revision: now.revision } : now;
    },
    subscribe: (hear) => {
      page.heard.add(hear);
      return () => void page.heard.delete(hear);
    },
  };
  return (
    <QuarkRunsContext value={pageRuns}>
      <QuarkWindowView
        id="quark:terminal"
        quark={own}
        runtime={runtimes[own.installation]}
        client={{} as QuarkClient}
        location={{ view: "terminals", params: {} }}
        navigate={ignore}
        open={ignore}
        peers={peers}
        readsEverywhere
        close={ignore}
        name={ignore}
        drawn={() => ignore}
        onViewFailure={ignore}
        onAskToFix={ignore}
        onStartAgain={ignore}
      />
    </QuarkRunsContext>
  );
}
