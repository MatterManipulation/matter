// A quark's card as an MCP App: what the build bundles with the quark's UI
// into each card's document (`matter/cards/<view>.html`), which Matter's
// endpoint serves to any client that shows MCP Apps. It speaks the standard's
// JSON-RPC to its host over postMessage, and needs nothing of Matter.
import { QuarkScopeContext } from "@matter/ui/host";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { CardSurfaceProps } from "./cards.ts";
import { matterFailure } from "./coded-error.ts";
import type { QuarkClient, QuarkUi } from "./contracts.ts";
import { MCP_APPS } from "./mcp-apps.ts";
import { scopeMark } from "./quark-scope.ts";
import { toolName } from "./tool-names.ts";

interface Message {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

/** The host's end of the standard's channel: requests answered by their ID,
 * and notifications and requests of the host's by method. Only the window
 * that holds the frame speaks for the host. */
function hostChannel(host: Window) {
  let next = 0;
  const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const handlers = new Map<string, (params: Record<string, unknown>) => unknown>();
  const send = (message: Message) => host.postMessage(message, "*");
  window.addEventListener("message", (event) => {
    if (event.source !== host) return;
    const message = event.data as Message;
    if (message?.jsonrpc !== "2.0") return;
    if (message.method) {
      const handler = handlers.get(message.method);
      const { id } = message;
      if (id === undefined) return void handler?.(message.params ?? {});
      void (async () => handler?.(message.params ?? {}))().then(
        (result) =>
          send(
            handler
              ? { jsonrpc: "2.0", id, result: result ?? {} }
              : { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } },
          ),
        (error: unknown) =>
          send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(error) } }),
      );
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) pending?.reject(new Error(message.error.message));
    else pending?.resolve(message.result);
  });
  return {
    /** A request of the host's; its signal cancels it, as MCP cancels one. */
    request(method: string, params: Record<string, unknown>, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const id = ++next;
      return new Promise<unknown>((resolve, reject) => {
        const cancel = () => {
          waiting.delete(id);
          send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
          reject(signal?.reason);
        };
        signal?.addEventListener("abort", cancel, { once: true });
        const settled = () => signal?.removeEventListener("abort", cancel);
        waiting.set(id, {
          resolve: (value) => {
            settled();
            resolve(value);
          },
          reject: (error) => {
            settled();
            reject(error);
          },
        });
        send({ jsonrpc: "2.0", id, method, params });
      });
    },
    notify(method: string, params: Record<string, unknown>) {
      send({ jsonrpc: "2.0", method, params });
    },
    on(method: string, handler: (params: Record<string, unknown>) => unknown) {
      handlers.set(method, handler);
    },
  };
}

class NotInMatter extends matterFailure<NotInMatter>()("NOT_IN_MATTER", {
  message: "This needs Matter.",
  guidance: "Open the quark in Matter for this.",
}) {}

/** What a card's client does outside Matter: only a link opens, through the host. */
function outsideClient(open: (url: string) => Promise<void>): QuarkClient {
  const refuse = () => Promise.reject(new NotInMatter());
  return {
    openSettings: () => {},
    pickDirectory: refuse,
    pickFile: refuse,
    pickSaveFile: refuse,
    pathOf: () => null,
    placeFile: refuse,
    fileUrl: (path) => path,
    openPath: refuse,
    showInFolder: refuse,
    openExternal: open,
    handToDraft: refuse,
  };
}

/** The host's theme as the document's: its style variables, which the
 * document's own stylesheet turns into Matter's roles, and its light or dark. */
function applyTheme(context: Record<string, unknown> | undefined) {
  const root = document.documentElement;
  const styles = context?.styles as { variables?: Record<string, unknown> } | undefined;
  for (const [name, value] of Object.entries(styles?.variables ?? {}))
    if (name.startsWith("--") && typeof value === "string") root.style.setProperty(name, value);
  if (context?.theme === "light" || context?.theme === "dark")
    root.style.colorScheme = context.theme;
}

/** Draws the card this document is for (its `matter-card` meta) once its
 * host has given the call's input and result, and keeps its host told of its
 * size. A call that failed draws nothing. */
export function startCardApp(ui: QuarkUi, quark: { id: string; title: string }) {
  const view = document.querySelector('meta[name="matter-card"]')?.getAttribute("content");
  const Card = view ? (ui.cards?.[view] as ComponentType<CardSurfaceProps> | undefined) : undefined;
  const container = document.getElementById("card");
  if (!Card || !container) throw new Error(`This document draws no card of ${quark.title}'s`);
  const host = hostChannel(window.parent);
  const root = createRoot(container);
  const call: { input?: unknown; result?: CallToolResult } = {};
  const client = outsideClient(async (url) => {
    await host.request("ui/open-link", { url });
  });
  const callTool: CardSurfaceProps["callTool"] = async (name, input = {}, signal) =>
    (await host.request(
      "tools/call",
      { name: toolName(quark.id, name), arguments: input },
      signal,
    )) as CallToolResult;
  const draw = () => {
    if (call.input === undefined || !call.result || call.result.isError) return;
    root.render(
      createElement(
        QuarkScopeContext.Provider,
        { value: { id: quark.id, installation: "" } },
        createElement(
          "div",
          scopeMark(quark.id),
          createElement(Card, {
            client,
            input: call.input,
            result: call.result.structuredContent,
            caller: { kind: "outside" },
            callTool,
          }),
        ),
      ),
    );
  };
  host.on("ui/notifications/tool-input", (params) => {
    call.input = params.arguments ?? {};
    draw();
  });
  host.on("ui/notifications/tool-result", (params) => {
    call.result = params as CallToolResult;
    draw();
  });
  host.on("ui/notifications/host-context-changed", (params) => applyTheme(params));
  host.on("ui/resource-teardown", () => root.unmount());
  // The card's own size, as it draws, never the frame's: the host gives the
  // frame that height, which a measure of the frame would only repeat.
  new ResizeObserver(() => {
    const { width, height } = container.getBoundingClientRect();
    host.notify("ui/notifications/size-changed", {
      width: Math.ceil(width),
      height: Math.ceil(height),
    });
  }).observe(container);
  void host
    .request("ui/initialize", {
      protocolVersion: MCP_APPS.protocol,
      appInfo: { name: `${quark.title}: ${view}`, version: "1" },
      appCapabilities: {},
    })
    .then((answer) => {
      applyTheme((answer as { hostContext?: Record<string, unknown> }).hostContext);
      host.notify("ui/notifications/initialized", {});
    });
}
