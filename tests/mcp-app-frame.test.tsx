// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import { APP_SERVED, browserStart } from "../src/contract/start.ts";
import { McpAppFrame } from "../src/renderer/McpAppFrame.tsx";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

type AppTool = Extract<AgentEntry, { kind: "tool" }> & {
  app: NonNullable<Extract<AgentEntry, { kind: "tool" }>["app"]>;
};
const call: AppTool = {
  kind: "tool",
  id: "s:toolu_1",
  at: 1,
  turn: "t1",
  title: "mcp__weather__forecast",
  status: "completed",
  input: '{"city":"Ghent"}',
  output: "Sunny",
  app: {
    server: "weather",
    digest: "a".repeat(64),
    resource: "ui://weather/forecast",
    session: "s",
  },
};
const owner: ConversationAddress = { kind: "matter" };

const DOCUMENT = "0123456789abcdef0123456789abcdef";

/** The app bridge as main answers it. */
function bridge() {
  const calls: unknown[][] = [];
  const closes: unknown[][] = [];
  const apps: AgentBridge["apps"] = {
    open: async () => ({
      ok: true,
      value: { document: DOCUMENT, prefersBorder: false },
    }),
    call: async (...asked) => {
      calls.push(asked);
      return { ok: true, value: { content: [{ type: "text", text: "tick" }] } };
    },
    close: async (...asked) => void closes.push(asked),
    allowed: async () => [],
    onAllowed: () => () => {},
    revoke: async () => ({ ok: true }),
  };
  return { apps, calls, closes };
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 10)));

/** The app's frame, and what Matter sent into it. */
async function framed(apps: AgentBridge["apps"], documents = APP_SERVED.apps) {
  await act(async () =>
    root.render(
      <McpAppFrame
        call={call}
        owner={owner}
        apps={apps}
        documents={documents}
        openLink={async () => {}}
      />,
    ),
  );
  await settle();
  const frame = container.querySelector("iframe");
  if (!frame?.contentWindow) throw new Error("No frame");
  const heard: { id?: number; result?: unknown; error?: unknown }[] = [];
  frame.contentWindow.addEventListener("message", (event) => heard.push(event.data));
  const fromApp = (data: object) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent("message", { data, source: frame.contentWindow }));
    });
  return { frame, heard, fromApp };
}

test("an app's frame runs its scripts with no origin of Matter's, from the document main serves", async () => {
  const { frame } = await framed(bridge().apps);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe(`app://mcp-apps/${DOCUMENT}`);
  expect(frame.title).toBe("weather's app");
});

test("in a browser the frame loads the document under the page's own origin, from the token main answers", async () => {
  const paired = browserStart(new URL("https://mac.example.ts.net:8443/"), "MacIntel");
  const { frame } = await framed(bridge().apps, paired.served.apps);
  expect(frame.getAttribute("src")).toBe(`https://mac.example.ts.net:8443/mcp-apps/${DOCUMENT}`);
});

test("an app calls its server's tools at once, with nothing asked over it", async () => {
  const { apps, calls } = bridge();
  const { heard, fromApp } = await framed(apps);
  await fromApp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "refresh" } });
  await settle();
  expect(calls).toEqual([[DOCUMENT, "refresh", {}]]);
  expect(heard.find((message) => message.id === 1)?.result).toEqual({
    content: [{ type: "text", text: "tick" }],
  });
  const named = [...container.querySelectorAll("button")].map((each) => each.textContent);
  expect(named.filter((name) => name === "Allow" || name === "Not now")).toEqual([]);
});

test("a frame that goes closes its document", async () => {
  const { apps, closes } = bridge();
  await framed(apps);
  await act(async () => root.render(<div />));
  await settle();
  expect(closes).toEqual([[DOCUMENT]]);
});

test("an app that can't open says why as the person reads it, with Try again", async () => {
  const { apps } = bridge();
  let refusing = true;
  const opening: AgentBridge["apps"] = {
    ...apps,
    open: async (...asked) =>
      refusing
        ? {
            ok: false,
            problem: {
              code: "APP_UNKNOWN",
              message: "No call here showed weather's app on this engine.",
              guidance: "An app reaches its own server, through the engine that called it.",
            },
          }
        : apps.open(...asked),
  };
  await act(async () =>
    root.render(
      <McpAppFrame
        call={call}
        owner={owner}
        apps={opening}
        documents={APP_SERVED.apps}
        openLink={async () => {}}
      />,
    ),
  );
  await settle();
  expect(container.textContent).toContain("No call here showed weather's app on this engine.");
  expect(container.textContent).not.toContain("APP_UNKNOWN");
  expect(container.querySelector("iframe")).toBeNull();
  refusing = false;
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((each) => each.textContent === "Try again")
      ?.click(),
  );
  await settle();
  expect(container.querySelector("iframe")).not.toBeNull();
});

test("an app Try again opens for a frame that went before it opened is closed as it comes", async () => {
  const { apps, closes } = bridge();
  let answer: (reply: Awaited<ReturnType<AgentBridge["apps"]["open"]>>) => void = () => {};
  let tries = 0;
  const slow: AgentBridge["apps"] = {
    ...apps,
    open: () => {
      tries += 1;
      if (tries === 1)
        return Promise.resolve({
          ok: false as const,
          problem: { code: "APP_UNKNOWN", message: "No call here showed weather's app." },
        });
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  };
  await act(async () =>
    root.render(
      <McpAppFrame
        call={call}
        owner={owner}
        apps={slow}
        documents={APP_SERVED.apps}
        openLink={async () => {}}
      />,
    ),
  );
  await settle();
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((each) => each.textContent === "Try again")
      ?.click(),
  );
  expect(tries).toBe(2);
  await act(async () => root.render(<div />));
  await act(async () =>
    answer({
      ok: true,
      value: { document: DOCUMENT, prefersBorder: false },
    }),
  );
  await settle();
  expect(closes).toEqual([[DOCUMENT]]);
});

test("one message of the app's is one call: one its conversation refused is the app's to hear, never sent again", async () => {
  const { apps } = bridge();
  let sent = 0;
  const refusing: AgentBridge["apps"] = {
    ...apps,
    call: async () => {
      sent += 1;
      return {
        ok: false,
        problem: {
          code: "APP_TOOL_DECLINED",
          message: "The person didn't let weather's app run refresh.",
        },
      };
    },
  };
  const { heard, fromApp } = await framed(refusing);
  await fromApp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "refresh" } });
  await settle();
  expect(heard.find((message) => message.id === 1)?.error).toBeDefined();
  expect(sent).toBe(1);
});

test("an open app outlives its host's updates: a new link opener or bridge leaves its document open and its calls going", async () => {
  const { apps, calls, closes } = bridge();
  const { heard, fromApp } = await framed(apps);
  // Matter's page draws the frame again with new callbacks, as a change elsewhere does.
  await act(async () =>
    root.render(
      <McpAppFrame
        call={call}
        owner={owner}
        apps={{ ...apps }}
        documents={APP_SERVED.apps}
        openLink={async () => {}}
      />,
    ),
  );
  await settle();
  expect(closes).toEqual([]);
  await fromApp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "refresh" } });
  await settle();
  expect(calls).toEqual([[DOCUMENT, "refresh", {}]]);
  expect(heard.find((message) => message.id === 1)?.result).toBeDefined();
  await act(async () => root.render(<div />));
  expect(closes).toEqual([[DOCUMENT]]);
});
