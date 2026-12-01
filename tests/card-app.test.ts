// @vitest-environment jsdom
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { KIT_COMMAND } from "./host-fixture.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface Message {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

test("a card's MCP App document draws the card from what its host gives, in its host's theme, and says its size", async () => {
  // Under the checkout, so the example resolves Matter's packages as the workshop's do.
  const root = resolve("artifacts", `card-app-test-${randomUUID()}`);
  roots.push(root);
  const directory = join(root, "tools");
  await cp(resolve("templates/examples/tools"), directory, { recursive: true });
  execFileSync(process.execPath, [KIT_COMMAND, "build", directory, "--out", join(root, "out")], {
    stdio: "pipe",
  });
  const html = await readFile(join(root, "out", "matter", "cards", "sent.html"), "utf8");

  // The page as a host's frame holds it, its host this test: what it posts
  // to its host is heard here.
  const posted: Message[] = [];
  window.postMessage = ((message: Message) => posted.push(message)) as typeof window.postMessage;
  window.ResizeObserver = class {
    constructor(private readonly heard: () => void) {}
    observe() {
      this.heard();
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  const page = new DOMParser().parseFromString(html, "text/html");
  document.head.replaceChildren(...page.head.childNodes);
  document.body.replaceChildren(
    ...[...page.body.childNodes].filter((node) => node.nodeName !== "SCRIPT"),
  );
  // Its one script, run as the frame runs it.
  new Function(page.querySelector("script")?.textContent ?? "")();
  const fromHost = (message: Message) =>
    window.dispatchEvent(new window.MessageEvent("message", { data: message, source: window }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  await settle();
  const initialize = posted.find((message) => message.method === "ui/initialize");
  expect(initialize?.params).toMatchObject({ protocolVersion: "2026-01-26" });
  fromHost({
    jsonrpc: "2.0",
    id: initialize?.id,
    result: {
      protocolVersion: "2026-01-26",
      hostContext: { theme: "dark", styles: { variables: { "--color-text-primary": "#eeeeee" } } },
    },
  });
  await settle();
  expect(posted.map((message) => message.method)).toContain("ui/notifications/initialized");
  const rootStyle = document.documentElement.style;
  expect(rootStyle.getPropertyValue("--color-text-primary")).toBe("#eeeeee");
  expect(rootStyle.colorScheme).toBe("dark");

  fromHost({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-input",
    params: { arguments: { to: "team", text: "Hello" } },
  });
  // Nothing draws before the call's result.
  await settle();
  expect(document.getElementById("card")?.textContent).toBe("");
  const sent = { to: "team", text: "Hello", at: "2026-10-26T10:00:00.000Z" };
  fromHost({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { content: [{ type: "text", text: JSON.stringify(sent) }], structuredContent: sent },
  });
  await settle();
  expect(document.getElementById("card")?.textContent).toBe("Sent to team: Hello");
  expect(
    posted.filter((message) => message.method === "ui/notifications/size-changed"),
  ).not.toEqual([]);
});
