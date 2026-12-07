import { expect, test } from "vitest";
import { anyAllowed, quarkActions } from "../src/renderer/AllowedActions.tsx";
import { markHeading, setupNeeds } from "../src/renderer/matter-status.tsx";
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
