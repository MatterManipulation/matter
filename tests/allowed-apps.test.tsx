// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import type { AppServer } from "../src/home/app-servers.ts";
import { AllowedActionsPage } from "../src/renderer/AllowedActions.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const standin: AppServer = {
  engine: "claude",
  server: "standin",
  identity: { digest: "a".repeat(64), declared: "the project's .mcp.json", reached: "node" },
};
const weather: AppServer = {
  engine: "codex",
  server: "weather",
  identity: {
    digest: "b".repeat(64),
    declared: "your config.toml",
    reached: "https://weather.example",
  },
};

/** Main's side of the allows: what it holds, each change it pushes, and the
 * takebacks asked, which `refusing` turns down. */
function main(allowed: AppServer[]) {
  let push: (allowed: AppServer[]) => void = () => {};
  const asked: AppServer[] = [];
  const state = { allowed, refusing: false };
  const apps = {
    allowed: async () => state.allowed,
    onAllowed: (listener: (allowed: AppServer[]) => void) => {
      push = listener;
      return () => {};
    },
    revoke: async (server: AppServer) => {
      asked.push(server);
      if (state.refusing)
        return { ok: false, problem: { code: "HOME_WRITE_FAILED", message: "The disk is full." } };
      state.allowed = state.allowed.filter((each) => each !== server);
      push(state.allowed);
      return { ok: true };
    },
  } as Pick<AgentBridge["apps"], "allowed" | "onAllowed" | "revoke"> as AgentBridge["apps"];
  return { apps, asked, state };
}

const page = (apps: AgentBridge["apps"]) =>
  act(async () =>
    root.render(
      <AllowedActionsPage
        seeWindows={false}
        onSeeWindows={() => {}}
        changeLook
        onChangeLook={() => {}}
        apps={apps}
        quarks={[]}
        onPermission={async () => {}}
        onOpenQuark={() => {}}
        onQuarks={() => {}}
      />,
    ),
  );
const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === label || each.textContent === label,
  );
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

test("Allowed actions lists each server whose apps the person allowed, by engine and what identifies it, and takes one back", async () => {
  const { apps, asked } = main([standin, weather]);
  await page(apps);
  await settle();
  const text = container.textContent ?? "";
  expect(text).toContain("standin");
  // Each shows its engine; what identifies it is on hover.
  const where = [...container.querySelectorAll("[title]")].map((each) => [
    each.textContent,
    each.getAttribute("title"),
  ]);
  expect(where).toEqual([
    ["Claude", "the project's .mcp.json · node"],
    ["Codex", "your config.toml · https://weather.example"],
  ]);
  await act(async () => button("Ask each time for standin on Claude")?.click());
  await settle();
  expect(asked).toEqual([standin]);
  expect(button("Ask each time for standin on Claude")).toBeUndefined();
  expect(button("Ask each time for weather on Codex")).toBeDefined();
});

test("a takeback that fails says why where it was asked, and the allow stays", async () => {
  const { apps, state } = main([standin]);
  state.refusing = true;
  await page(apps);
  await settle();
  await act(async () => button("Ask each time for standin on Claude")?.click());
  await settle();
  expect(container.textContent).toContain("The disk is full.");
  expect(button("Ask each time for standin on Claude")?.disabled).toBe(false);
});

test("with no app always allowed, Allowed actions says nothing of apps", async () => {
  const { apps, state } = main([standin]);
  await page(apps);
  await settle();
  const section = () => container.querySelector('[aria-label="MCP apps allowed without asking"]');
  expect(section()).not.toBeNull();
  // The last one taken back, the section goes with it.
  state.refusing = false;
  await act(async () => button("Ask each time for standin on Claude")?.click());
  await settle();
  expect(section()).toBeNull();
  expect(container.textContent).not.toContain("standin");
});
