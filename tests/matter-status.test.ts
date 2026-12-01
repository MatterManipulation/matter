import { expect, test } from "vitest";
import { anyAllowed, quarkActions } from "../src/renderer/AllowedActions.tsx";
import { markHeading, matterStatus, setupNeeds } from "../src/renderer/matter-status.tsx";
import type { LoadedUi, Runtime } from "../src/renderer/quark-runtime.tsx";
import type { WaitingItem } from "../src/renderer/waiting.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { UnseenNotification } from "../src/sdk/notifications.ts";

const quark = (
  id: string,
  manifest: Partial<QuarkDescriptor["manifest"]> = {},
): QuarkDescriptor => ({
  manifest: {
    id,
    title: id.toUpperCase(),
    version: "1.0.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    renderer: "ui.js",
    description: id,
    operations: [],
    ...manifest,
  },
  installation: id,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: `/quarks/${id}` },
  rendererUrl: `app://matter/quarks/${id}/ui.js`,
});
const noUpdates = { offered: new Set<string>(), review: () => {} };

test("quarks Matter couldn't build again for this Matter lead as how many need an update, each taking its own", () => {
  const behind = (id: string): QuarkDescriptor => ({
    ...quark(id),
    status: "unavailable",
    error: "Needs an update for this Matter",
    rebuild: { failed: { code: "QUARK_NEEDS_UPDATE", message: "Needs an update for this Matter" } },
    source: {
      kind: "git",
      url: "https://example.com/quarks.git",
      ref: "main",
      path: id,
      commit: "1".repeat(40),
      tree: "2".repeat(40),
    },
  });
  const ignore = () => {};
  const asked: string[][] = [];
  const status = (quarks: QuarkDescriptor[]) =>
    matterStatus(
      { quarks, hostStatus: "ready", permissions: { installations: {}, seeWindows: true } },
      {},
      ignore,
      ignore,
      ignore,
      ignore,
      { offered: new Set(["board", "notes"]), review: (ids) => asked.push(ids) },
    );
  // The one without an update offered counts too; the menu's line of updates reviews them.
  const several = status([behind("board"), behind("notes"), behind("pages")]);
  expect(several.title).toBe("3 quarks need an update");
  expect(several.needUpdate).toBe(3);
  // Each says it isn't ready rather than that it couldn't start, and takes its own update.
  const board = several.items.find((item) => item.quark === "board");
  expect(board).toMatchObject({
    summary: "Not ready for this Matter",
    problem: "BOARD needs an update",
  });
  board?.action?.run();
  expect(several.items.find((item) => item.quark === "pages")?.action?.label).toBe("See why");
  // One alone leads by its name, before any other failure.
  const crashed: QuarkDescriptor = { ...quark("atlas"), status: "failed", error: "It crashed" };
  expect(status([crashed, behind("board")]).title).toBe("BOARD needs an update");
  expect(asked).toEqual([["board"]]);
  // While Matter builds any again, it is getting ready, and nothing is counted yet.
  const building = status([
    behind("board"),
    behind("notes"),
    { ...behind("pages"), error: "Matter is building it again", rebuild: {} },
  ]);
  expect(building.items).toContainEqual(
    expect.objectContaining({ quark: "pages", tone: "active", summary: "Getting ready" }),
  );
  expect(building.title).toBe("Updating your quarks for this Matter");
  expect(building.needUpdate).toBe(0);
});

test("quarks made from a folder that need changes for this Matter lead on their own, for Matter's agent, never counted with updates", () => {
  const changing = (id: string): QuarkDescriptor => ({
    ...quark(id),
    status: "unavailable",
    error: "Needs changes for this Matter",
    rebuild: { failed: { code: "QUARK_NEEDS_UPDATE", message: "Needs changes for this Matter" } },
  });
  const ignore = () => {};
  const asked: string[] = [];
  const status = (quarks: QuarkDescriptor[]) =>
    matterStatus(
      { quarks, hostStatus: "ready", permissions: { installations: {}, seeWindows: true } },
      {},
      ignore,
      ignore,
      ignore,
      (problem) => asked.push(problem),
      // Another quark's ordinary update waits, on the menu's own line.
      { offered: new Set(["time"]), review: ignore },
    );
  const two = status([changing("awesome"), changing("crasher")]);
  expect(two.title).toBe("2 quarks need changes");
  expect(two.needUpdate).toBe(0);
  two.worst?.action?.run();
  const awesome = two.items.find((item) => item.quark === "awesome");
  expect(awesome).toMatchObject({ problem: "AWESOME needs changes" });
  awesome?.action?.run();
  expect(asked).toEqual([
    "AWESOME and CRASHER need changes for this Matter",
    "AWESOME needs changes for this Matter",
  ]);
  expect(status([changing("awesome")]).title).toBe("AWESOME needs changes");
  // Beside a marketplace quark that needs its update, which leads, they keep their own line.
  const behind: QuarkDescriptor = {
    ...changing("board"),
    error: "It was made for an older Matter and needs an update",
    source: {
      kind: "git",
      url: "https://example.com/quarks.git",
      ref: "main",
      path: "board",
      commit: "1".repeat(40),
      tree: "2".repeat(40),
    },
  };
  const mixed = status([behind, changing("awesome"), changing("crasher")]);
  expect(mixed.title).toBe("BOARD needs an update");
  expect(mixed.needUpdate).toBe(1);
  expect(mixed.changes?.problem).toBe("2 quarks need changes");
  expect(mixed.changes).not.toBe(mixed.worst);
  // While any quark, on or off, is still being built again, nothing is counted or offered.
  const off: QuarkDescriptor = {
    ...changing("later"),
    enabled: false,
    status: "disabled",
    rebuild: {},
  };
  const waiting = status([behind, changing("awesome"), off]);
  expect(waiting.title).toBe("Updating your quarks for this Matter");
  expect(waiting.worst).toBeUndefined();
  expect(waiting.changes).toBeUndefined();
});

test("a quark needs setup at the page of the first thing its backend still needs", () => {
  const keys = {
    ...quark("keys", {
      settingsPages: [
        { id: "account", title: "Account" },
        { id: "vault", title: "Vault" },
      ],
    }),
    setup: [
      { page: "vault", label: "Vault locked" },
      { page: "account", label: "Sign in" },
    ],
  };
  const calm = quark("calm", { settingsPages: [{ id: "main", title: "Main" }] });
  const needs = setupNeeds([keys, calm]);
  expect(Object.keys(needs)).toEqual(["keys"]);
  expect(needs.keys).toEqual({ name: "KEYS", tab: "vault", label: "Vault locked" });
});

test("a need naming a setting is set up at its row on the quark's Settings tab", () => {
  const keys = {
    ...quark("keys", {
      settingRows: [{ key: "server", kind: "text", title: "Server", help: "", default: "" }],
    }),
    setup: [{ setting: "server", label: "Choose a server" }],
  };
  expect(setupNeeds([keys]).keys).toEqual({
    name: "KEYS",
    tab: ":settings",
    row: "server",
    label: "Choose a server",
  });
});

const health = { line: "Matter is running", tone: "ok" as const, attention: false };
const failed = { line: "Board failed", tone: "danger" as const, attention: true };
const asking: WaitingItem = {
  computer: "here",
  kind: "confirmation",
  id: "c1",
  askedAt: 1,
  request: {
    id: "c1",
    askedAt: 1,
    requester: { id: "keys", installation: "keys", title: "Keys" },
    title: "Unlock?",
    rows: [],
    confirmLabel: "Unlock",
  },
};
const told: UnseenNotification = {
  id: "n1",
  quark: { id: "board", title: "Board", installation: "board" },
  notification: { title: "Build done" },
  at: 2,
};

test("the mark leads with what waits, then a failure, then the newest notification", () => {
  expect(markHeading(failed, asking, told).lead).toBe("waiting");
  expect(markHeading(failed, undefined, told)).toEqual({ lead: "health", ...failed });
  expect(markHeading(health, undefined, told)).toMatchObject({
    lead: "notification",
    attention: true,
  });
  expect(markHeading(health, undefined, undefined)).toEqual({ lead: "health", ...health });
});

test("allowed actions: each installed quark's, on or not, with what each needs and where", () => {
  const board = quark("board", {
    permissions: [
      { id: "deploy", title: "Deploy" },
      { id: "read", title: "Read" },
    ],
    settingsPages: [{ id: "tokens", title: "Tokens" }],
    operations: [
      ["deploy_web", "Deploy the web app"],
      ["deploy_api", "Deploy the API"],
      ["read_logs", "Read logs"],
    ].map(([name, title]) => ({
      name: name as string,
      title: title as string,
      description: "",
      effect: "write" as const,
      permission: name?.startsWith("deploy") ? "deploy" : "read",
      service: "board.agent",
      member: name as string,
      inputSchema: { type: "object" },
    })),
  });
  const stopped = { ...quark("mail", { permissions: [{ id: "send", title: "Send" }] }) };
  stopped.enabled = false;
  stopped.status = "disabled";
  const listed = quarkActions(
    [
      quark("plain"),
      { ...board, setup: [{ page: "tokens", label: "Add a token", holds: ["deploy"] }] },
      stopped,
    ],
    { board: { read: true }, mail: { send: true } },
  );
  // A quark without permissions has none; a stopped one's still show, to turn off.
  expect(listed.map(({ quark, running }) => [quark.manifest.id, running])).toEqual([
    ["board", true],
    ["mail", false],
  ]);
  expect(listed[0]?.actions).toEqual([
    {
      id: "deploy",
      title: "Deploy",
      on: false,
      need: { label: "Add a token", place: { tab: "tokens", title: "Settings" } },
    },
    { id: "read", title: "Read", on: true },
  ]);
  expect(listed[1]?.actions.map(({ on }) => on)).toEqual([true]);
  expect(anyAllowed(listed)).toBe(true);
  expect(anyAllowed(quarkActions([board], {}))).toBe(false);
});

test("a quark whose binding lost its state stands so in Matter's status, with Reload, though only its Controller draws", () => {
  const worker = quark("worker");
  let reloads = 0;
  const lost: Runtime = {
    phase: "ready",
    ui: {} as LoadedUi,
    run: "none",
    lost: { cause: "a gap", reconnect: () => void reloads++ },
  };
  const ignore = () => {};
  const summary = matterStatus(
    { quarks: [worker], hostStatus: "ready", permissions: { installations: {}, seeWindows: true } },
    { worker: lost },
    ignore,
    ignore,
    ignore,
    ignore,
    noUpdates,
  );
  const item = summary.items.find((each) => each.quark === "worker");
  expect(item).toMatchObject({
    tone: "danger",
    summary: "Stopped updating",
    problem: "WORKER stopped updating",
    action: { label: "Reload" },
  });
  expect(summary.title).toBe("WORKER stopped updating");
  item?.action?.run();
  expect(reloads).toBe(1);
  // While Reload binds it again, the status says so.
  const again = matterStatus(
    { quarks: [worker], hostStatus: "ready", permissions: { installations: {}, seeWindows: true } },
    { worker: { phase: "loading", ui: {} as LoadedUi, reloading: true } },
    ignore,
    ignore,
    ignore,
    ignore,
    noUpdates,
  );
  expect(again.items.find((each) => each.quark === "worker")).toMatchObject({
    tone: "active",
    summary: "Reloading",
  });
});

test("a quark whose UI failed names what of it the person sees fail: its window, its settings page, or its work in the background", () => {
  const failed: Runtime = { phase: "error", error: "It threw", ui: {} as LoadedUi };
  const ignore = () => {};
  const shown = (each: QuarkDescriptor) =>
    matterStatus(
      { quarks: [each], hostStatus: "ready", permissions: { installations: {}, seeWindows: true } },
      { [each.manifest.id]: failed },
      ignore,
      ignore,
      ignore,
      ignore,
      noUpdates,
    ).items.find((item) => item.quark === each.manifest.id);
  expect(shown(quark("board", { window: { width: 600, height: 400 } }))).toMatchObject({
    summary: "Its window didn't load",
    problem: "BOARD's window doesn't work",
  });
  expect(shown(quark("keys", { settingsPages: [{ id: "key", title: "Key" }] }))).toMatchObject({
    summary: "Its settings page didn't load",
    problem: "KEYS's settings page doesn't work",
  });
  // Only its Controller draws: nothing else of it shows, so its work does.
  expect(shown(quark("worker"))).toMatchObject({
    summary: "Its work in the background stopped",
    problem: "WORKER's work in the background stopped",
  });
});
