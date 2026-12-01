// @vitest-environment jsdom
// `CopyButton` from `@matter/ui`: Matter's own Copy, a quark's too. A press
// puts its text on the clipboard, and then its name reads Copied. Where the
// copy can't happen (the browser refuses it, or has no clipboard to write
// to, as a phone's page may), the press never throws, nothing says Copied,
// and beside the button the person reads what to do instead. Its text may
// be asked for at the press, and it can be off. Matter's other Copy buttons
// (Settings' addresses and commands among them) say a copy that didn't
// happen in a toast, and never throw.
import { CopyButton } from "@matter/ui";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { Copyable } from "../src/renderer/settings/connections/copy.tsx";

const { toasts } = vi.hoisted(() => ({ toasts: [] as string[] }));
vi.mock("sonner", () => ({ toast: { error: (text: string) => void toasts.push(text) } }));
afterEach(() => {
  toasts.length = 0;
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The page's clipboard as the browser offers it, or none. */
const clipboard = (value: Pick<Clipboard, "writeText"> | undefined) =>
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
afterEach(() => clipboard(undefined));

/** A Copy button pressed once: its name after, and what shows beside it. */
async function pressed(props: Partial<ComponentProps<typeof CopyButton>> = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(<CopyButton text="/srv/report.pdf" label="Copy the path" {...props} />),
  );
  const button = () => container.querySelector("button");
  const before = button()?.getAttribute("aria-label");
  await act(async () => button()?.click());
  const after = {
    before,
    name: button()?.getAttribute("aria-label"),
    copied: button()?.hasAttribute("data-copied"),
    said: container.querySelector('[role="alert"]')?.textContent ?? null,
  };
  await act(async () => root.unmount());
  container.remove();
  return after;
}

test("CopyButton has Matter's look outside a conversation: its styles are the conversation's, scoped by that class", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<CopyButton text="x" label="Copy" />));
  expect(
    container.querySelector("button")?.matches(".matter-conversation.conversation-icon-button"),
  ).toBe(true);
  await act(async () => root.unmount());
  container.remove();
});

test("CopyButton copies its text, then says Copied", async () => {
  const copied: string[] = [];
  clipboard({ writeText: async (text: string) => void copied.push(text) });
  expect(await pressed()).toEqual({
    before: "Copy the path",
    name: "Copied",
    copied: true,
    said: null,
  });
  expect(copied).toEqual(["/srv/report.pdf"]);
});

test("a copy the browser refuses says so beside the button, never Copied", async () => {
  clipboard({ writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) });
  expect(await pressed()).toEqual({
    before: "Copy the path",
    name: "Copy the path",
    copied: false,
    said: "Couldn't copy. Select the text and copy it.",
  });
});

test("with no clipboard in the browser, the press doesn't throw and says the same", async () => {
  clipboard(undefined);
  expect(await pressed()).toEqual({
    before: "Copy the path",
    name: "Copy the path",
    copied: false,
    said: "Couldn't copy. Select the text and copy it.",
  });
});

test("a text asked for at the press is the one copied", async () => {
  const copied: string[] = [];
  clipboard({ writeText: async (text: string) => void copied.push(text) });
  let asked = 0;
  const output = async () => `line ${++asked}`;
  expect(await pressed({ text: output })).toMatchObject({ name: "Copied", copied: true });
  expect(copied).toEqual(["line 1"]);
});

test("a text that can't be had at the press is a copy that didn't happen, never a throw", async () => {
  const copied: string[] = [];
  clipboard({ writeText: async (text: string) => void copied.push(text) });
  expect(await pressed({ text: () => Promise.reject(new Error("The terminal closed.")) })).toEqual({
    before: "Copy the path",
    name: "Copy the path",
    copied: false,
    said: "Couldn't copy. Select the text and copy it.",
  });
  expect(copied).toEqual([]);
});

test("off, a press copies nothing and says nothing", async () => {
  const copied: string[] = [];
  clipboard({ writeText: async (text: string) => void copied.push(text) });
  expect(await pressed({ disabled: true })).toEqual({
    before: "Copy the path",
    name: "Copy the path",
    copied: false,
    said: null,
  });
  expect(copied).toEqual([]);
});

/** Settings' Copy of an address pressed once: its name after. */
async function addressCopied() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(<Copyable text="studio.tail1234.ts.net" label="Copy the address" />),
  );
  await act(async () => container.querySelector("button")?.click());
  const name = container.querySelector("button")?.getAttribute("aria-label");
  await act(async () => root.unmount());
  container.remove();
  return name;
}

test("Settings' Copy with no clipboard in the browser doesn't throw: a toast says it couldn't copy", async () => {
  clipboard(undefined);
  expect(await addressCopied()).toBe("Copy the address");
  expect(toasts).toEqual(["Matter couldn't copy it."]);
});

test("Settings' Copy the browser refuses says it couldn't copy, never Copied", async () => {
  clipboard({ writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) });
  expect(await addressCopied()).toBe("Copy the address");
  expect(toasts).toEqual(["Matter couldn't copy it."]);
});

test("Settings' Copy copies its text, then says Copied", async () => {
  const copied: string[] = [];
  clipboard({ writeText: async (text: string) => void copied.push(text) });
  expect(await addressCopied()).toBe("Copied");
  expect(copied).toEqual(["studio.tail1234.ts.net"]);
  expect(toasts).toEqual([]);
});
