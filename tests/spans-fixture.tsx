// Two computers' Matters running Board at a source, as a page reaches them:
// scripted mains behind the real `windowPort`, each answering a watch with
// its own state, whose IDs collide with the other's.
import * as Schema from "effect/Schema";
import type { AgentBridge } from "../src/agent/bridge.ts";
import type { Connection } from "../src/renderer/connections.ts";
import type { MatterState, QuarkDescriptor, QuarkManifest } from "../src/sdk/contracts.ts";
import type { DesktopBridge, QuarkSourceView } from "../src/sdk/desktop.ts";
import type { LiveUpdate } from "../src/sdk/live-frame.ts";
import { defineService } from "../src/sdk/service.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";

export const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const Item = Schema.Struct({ id: Schema.String, title: Schema.String });
export const items = defineService("items", { items: Schema.Array(Item) });
export const views = defineViews({
  home: { title: "Board", params: Schema.Struct({}) },
  item: { title: "Item", params: Schema.Struct({ id: Schema.String }) },
});

export const AT_COMMIT: Extract<QuarkSourceView, { kind: "git" }> = {
  kind: "git",
  url: "https://example.org/board.git",
  ref: "main",
  commit: "a".repeat(40),
  tree: "b".repeat(40),
};
/** Board installed as `installation`, but for what `more` says. */
export const board = (
  installation: string,
  {
    manifest,
    ...more
  }: { manifest?: Partial<QuarkManifest> } & Partial<Omit<QuarkDescriptor, "manifest">> = {},
) =>
  ({
    manifest: {
      id: "board",
      title: "Board",
      version: "1.0.0",
      kit: "2026.11.30.05",
      backend: { entry: "matter/backend.mjs" },
      renderer: "ui.js",
      window: { width: 600, height: 400 },
      icon: "icon.svg",
      views: viewsManifest(views),
      description: "A board for tests.",
      operations: [],
      ...manifest,
    },
    installation,
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: AT_COMMIT,
    rendererUrl: `/quarks/board/${installation}/ui.js`,
    ...more,
  }) as QuarkDescriptor;

/** A computer's Matter running Board at `source`, whose state is `listed`:
 * each watch the window's port makes is answered with it. */
export function computer(
  id: string,
  name: string,
  listed: readonly { id: string; title: string }[],
  source: QuarkSourceView = AT_COMMIT,
  more: {
    readonly bridge?: Partial<DesktopBridge>;
    readonly quark?: Partial<QuarkDescriptor>;
  } = {},
) {
  const heard = new Set<(update: LiveUpdate) => void>();
  /** Each state member a window's port asked this computer to follow. */
  const watched: string[] = [];
  /** What this computer was last told the page shows of its quarks. */
  const seen: string[][] = [];
  let state: MatterState = {
    quarks: [board(`board-${name}`, { source, ...more.quark })],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const told = new Set<(state: MatterState) => void>();
  const matter: DesktopBridge = desktopBridge({
    computer: { id, name, icon: "desktop" },
    state: async () => state,
    subscribe: (listener) => {
      told.add(listener);
      return () => told.delete(listener);
    },
    served: { files: `/files-of-${name}`, apps: `/apps-of-${name}` },
    seen: async (ids) => void seen.push(ids),
    watch: async (quarkId, _service, member, watch) => {
      watched.push(member);
      queueMicrotask(() => {
        const sent = {
          quarkId,
          watch,
          frame: { seq: 0, value: member === "items" ? listed : null },
        };
        for (const listener of [...heard]) listener(sent);
      });
      return { ok: true };
    },
    unwatch: async () => {},
    subscribeServices: (listener) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    ...more.bridge,
  });
  const agent: AgentBridge = agentBridge();
  /** Its Board changed as `change` says, as an update or a rebuild in place leaves it. */
  const changed = (change: Partial<QuarkDescriptor>) => {
    state = {
      ...state,
      quarks: state.quarks.map((quark) => ({ ...quark, ...change }) as QuarkDescriptor),
    };
    for (const listener of [...told]) listener(state);
  };
  return { matter, agent, watched, seen, changed };
}

export const reached = (there: ReturnType<typeof computer>): Connection => ({
  computer: there.matter.computer,
  matter: there.matter,
  agent: there.agent,
  base: `/computers/${there.matter.computer.id}`,
  state: { kind: "live" },
});
