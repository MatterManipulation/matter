import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { PageBridge } from "../../../src/contract/channels.ts";
import { deviceOf } from "../../../src/renderer/bridges.ts";
import { ownConnection } from "../../../src/renderer/connections.ts";
import { ShellAtoms } from "../../../src/renderer/shell/registry.tsx";
import { UpdateAllSheet } from "../../../src/renderer/UpdateAllSheet.tsx";
import { INSTALLED, sessionOn, viewOf } from "../../agent-store-fixture.tsx";
import { agentBridge, desktopBridge } from "../../bridge-fixture.ts";
import "../../../src/renderer/index.css";

const frame = () => new Promise((done) => requestAnimationFrame(done));
let root: Root | undefined;
async function draw(state: "read" | "after" | "refused", theme: string) {
  document.body.setAttribute("style", theme);
  root?.unmount();
  root = createRoot(document.getElementById("root") as HTMLElement);
  const bridge = desktopBridge({
    computer: { id: "here", name: "Studio", icon: "desktop" },
  }) as PageBridge;
  const agent = agentBridge({
    view: async () =>
      viewOf({
        session: sessionOn("codex", { activity: { state: "working", since: 1 } }),
        engines: {
          ...viewOf().engines,
          codex: {
            ...INSTALLED,
            program: { by: "person", path: "/usr/bin/codex", version: "0.174.0" },
            release: { latest: "0.177.3", by: "npm" },
          },
        },
      }),
    request: async () => (state === "after" ? new Promise(() => {}) : { ok: true }),
  });
  const source = {
    kind: "git",
    url: "https://example.com/notes.git",
    ref: "main",
    commit: "a".repeat(40),
    tree: "b".repeat(40),
  } as const;
  const notes = { id: "notes", title: "Notes", version: "1.1.0", summary: "Write notes" };
  const commit = "c".repeat(40);
  bridge.quarks.snapshot = async () => ({
    installed: [
      {
        ...notes,
        source,
        installation: "notes",
        enabled: true,
        revision: "a".repeat(64),
        update: { commit },
      },
    ],
    building: [],
    failed: [],
  });
  bridge.quarks.prepareUpdate = async () => ({
    ok: true,
    review: {
      id: "review",
      kind: "update",
      folder: "/notes",
      source: { ...source, commit },
      quark: { ...notes, version: "1.2.0" },
      permissions: [],
      changes: {
        version: { from: notes.version, to: "1.2.0" },
        permissionsAdded: [{ id: "share", title: "Share notes" }],
        permissionsRemoved: [],
      },
    },
  });
  bridge.quarks.applyUpdates = async () => [null];
  const version = "2026.11.21.09";
  bridge.updates.snapshot = async () => ({
    version,
    status: { kind: "upToDate" },
    ready: { version: "2026.11.22.10", how: "restart" },
  });
  bridge.computers.pressFor = async () => ({
    kind: "press",
    from: version,
    press: { kind: "ready", working: 0 },
  });
  bridge.computers.update = async () => ({ kind: "refused", why: "busy", version });
  const peer = ownConnection(
    desktopBridge({ computer: { id: "spark", name: "Spark", icon: "desktop" } }),
    agentBridge(),
  );
  flushSync(() =>
    root?.render(
      <ShellAtoms bridge={bridge} agent={agent} elsewhere={[peer]}>
        <UpdateAllSheet
          device={deviceOf(bridge, agent)}
          initial="all"
          hidden={false}
          onHide={() => {}}
          onClose={() => {}}
          onStatus={() => {}}
          ask={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  await frame();
  await frame();
  if (state !== "read")
    [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")]
      .find((b) => b.textContent === "Update everything")
      ?.click();
  await frame();
  await frame();
}
function read() {
  const sheet = document.querySelector<HTMLElement>("[role=dialog]");
  if (!sheet) throw new Error("No sheet drawn");
  const box = sheet.getBoundingClientRect();
  return {
    inside: box.left >= 0 && box.right <= innerWidth,
    sideways:
      document.documentElement.scrollWidth > innerWidth || sheet.scrollWidth > sheet.clientWidth,
    lines: [...sheet.querySelectorAll(".update-all-computer")].map((e) => e.textContent),
    buttons: [...sheet.querySelectorAll("button")].map((e) => e.textContent),
  };
}
Object.assign(window, { draw, read });
