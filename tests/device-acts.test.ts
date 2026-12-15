// @vitest-environment jsdom

import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { UpdatesBridge } from "../src/renderer/bridges.ts";
import { onThisDevice } from "../src/renderer/device-acts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { agentBridge, desktopBridge, quietDictation } from "./bridge-fixture.ts";

/** The tabs this browser opened. */
let tabs: string[];
/** Whether a press is live now, as the browser says. */
let pressed: boolean;
beforeEach(() => {
  tabs = [];
  pressed = true;
  vi.spyOn(window, "open").mockImplementation((url) => {
    tabs.push(String(url));
    return null;
  });
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    get: () => ({ isActive: pressed, hasBeenActive: true }),
  });
});
afterEach(() => {
  toast.dismiss();
  vi.restoreAllMocks();
});

const SERVED = {
  files: "https://mac.example.ts.net:8443/files",
  apps: "https://mac.example.ts.net:8443/mcp-apps",
};

/** The bridges a page on another device has, over a server that keeps what it was asked. */
function paired() {
  const asked: string[] = [];
  const ask =
    (name: string) =>
    async (..._args: unknown[]): Promise<never> => {
      asked.push(name);
      return undefined as never;
    };
  const server: DesktopBridge = desktopBridge({
    served: SERVED,
    openExternal: ask("openExternal"),
    openPath: ask("openPath"),
    showInFolder: ask("showInFolder"),
    pickDirectory: ask("pickDirectory"),
    pickFile: ask("pickFile"),
    pickSaveFile: ask("pickSaveFile"),
    updates: {
      snapshot: async () => ({ version: "1", status: { kind: "upToDate" } }),
      subscribe: () => () => {},
      apply: ask("apply"),
      download: ask("download"),
      check: ask("check"),
      leaveTestBuilds: ask("leaveTestBuilds"),
      restart: ask("restart"),
      working: ask("working"),
    } satisfies UpdatesBridge as UpdatesBridge,
    dictation: {
      ...quietDictation,
      toggle: ask("toggle"),
      openMicrophoneSettings: ask("openMicrophoneSettings"),
    },
  });
  const agent = agentBridge({
    keepDrafts: ask("keepDrafts"),
    openAttachment: ask("openAttachment"),
  });
  return { ...onThisDevice(server, agent), asked };
}

test("a link, the download page and an attachment open in a tab here under the press, drafts need no keeping, and the server is asked none", async () => {
  const { matter, agent, asked } = paired();
  await matter.openExternal("https://example.com/notes");
  await matter.updates.download();
  expect(await agent.openAttachment({ id: "a1", name: "shot 1.png" })).toEqual({ ok: true });
  await agent.keepDrafts();
  expect(tabs).toEqual([
    "https://example.com/notes",
    "https://mattermanipulation.com/#get",
    "/attachments/a1/shot%201.png",
  ]);
  await expect(matter.openExternal("file:///etc/passwd")).rejects.toThrow();
  expect(tabs).toHaveLength(3);
  expect(asked).toEqual([]);
});

test("a chooser, opening a file and showing it in its folder are refused in words that say where they are done, and the server is asked none", async () => {
  const { matter, asked } = paired();
  for (const choose of [
    () => matter.pickDirectory("Open"),
    () => matter.pickFile(),
    () => matter.pickSaveFile({ suggestedName: "a.txt" }),
    () => matter.openPath("/Users/me/Notes/plan.pdf"),
    () => matter.showInFolder("/Users/me/Notes/plan.pdf"),
  ])
    await expect(choose()).rejects.toMatchObject({
      code: "ON_THE_COMPUTER",
      message: "This is done in Matter on the computer.",
    });
  expect(asked).toEqual([]);
});

/** The toast whose title is `title`, as sonner holds it: what the person reads, and its one action. */
function toastOf(title: string) {
  const shown = toast.getToasts().find((each) => "title" in each && each.title === title);
  const action = shown && "action" in shown ? shown.action : undefined;
  if (!action || typeof action !== "object" || !("label" in action))
    throw new Error(`No toast ${title} with an action`);
  return { label: action.label, press: () => action.onClick({} as never) };
}

test("once no press is live, a toast holds the link to open", async () => {
  const { matter, asked } = paired();
  pressed = false;
  await matter.openExternal("https://example.com/later");
  expect(tabs).toEqual([]);
  const link = toastOf("https://example.com/later");
  expect(link.label).toBe("Open");
  link.press();
  expect(tabs).toEqual(["https://example.com/later"]);
  expect(asked).toEqual([]);
});
