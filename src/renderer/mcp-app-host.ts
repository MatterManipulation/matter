import type { JsonValue } from "../sdk/json.ts";
import { MCP_APPS } from "../sdk/mcp-apps.ts";
import {
  parseAppLink,
  parseAppToolCall,
  readAppMessage,
  readAppSize,
} from "./mcp-app-host-schema.ts";

/** What a call gives its app, as its record holds it now. */
export interface AppCall {
  /** Its arguments, when the record kept them whole. */
  input?: Record<string, unknown>;
  /** Its result as the app reads it, once the call ended with one. */
  result?: JsonValue;
  /** It ended with no result: stopped, or Matter stopped first. */
  cancelled?: boolean;
}

/** What Matter, an app's host, does for it. */
export interface AppHostSide {
  /** Sends the app a message, over its frame's `postMessage`. */
  post(message: object): void;
  /** The call, as its record is now. */
  call(): AppCall;
  /** One of the app's own server's tools, as the conversation's mode lets it run. */
  callTool(name: string, args: Record<string, unknown>): Promise<JsonValue>;
  /** Opens a web link in the person's browser. */
  openLink(url: string): Promise<void>;
  /** The app's content is this tall. */
  resized(height: number): void;
  /** Matter's theme and more, as the standard's host context says it. */
  context(): Record<string, unknown>;
}

/**
 * Matter's side of an MCP App's JSON-RPC (protocol 2026-01-26): it answers
 * the app's requests, gives it the call's input and result once it says it
 * is ready, and its theme. What it doesn't offer it refuses, so the app knows.
 */
export function appHost(side: AppHostSide) {
  let ready = false;
  const sent = { input: false, end: false };
  const notify = (method: string, params: object) => side.post({ jsonrpc: "2.0", method, params });
  /** What the app hasn't been given of the call yet. */
  const give = () => {
    if (!ready) return;
    const call = side.call();
    if (!sent.input && call.input) {
      sent.input = true;
      notify("ui/notifications/tool-input", { arguments: call.input });
    }
    if (sent.end) return;
    if (call.result !== undefined) {
      sent.end = true;
      notify("ui/notifications/tool-result", call.result as object);
    } else if (call.cancelled) {
      sent.end = true;
      notify("ui/notifications/tool-cancelled", { reason: "The call ended without a result" });
    }
  };
  const answers: Record<string, (params: Record<string, unknown>) => Promise<unknown>> = {
    "ui/initialize": async () => ({
      protocolVersion: MCP_APPS.protocol,
      hostInfo: { name: "Matter", version: "1" },
      hostCapabilities: { openLinks: {}, serverTools: {} },
      hostContext: side.context(),
    }),
    "tools/call": async (params) => {
      const call = parseAppToolCall(params);
      return side.callTool(call.name, call.arguments ?? {});
    },
    "ui/open-link": async (params) => {
      const { url } = parseAppLink(params);
      if (!/^https?:/.test(url)) throw new Error("Only web links open");
      await side.openLink(url);
      return {};
    },
    "ui/request-display-mode": async () => ({ mode: "inline" }),
    ping: async () => ({}),
  };
  return {
    /** A message the app's frame posted. */
    receive(data: unknown) {
      const parsed = readAppMessage(data);
      if (parsed === undefined) return;
      const { id, method, params = {} } = parsed;
      if (id === undefined) {
        if (method === "ui/notifications/initialized") {
          ready = true;
          give();
        }
        if (method === "ui/notifications/size-changed") {
          const measured = readAppSize(params);
          if (measured !== undefined) side.resized(measured.height);
        }
        return;
      }
      const answer = answers[method];
      if (!answer)
        return side.post({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Matter doesn't offer ${method}` },
        });
      answer(params).then(
        (result) => side.post({ jsonrpc: "2.0", id, result }),
        (error: unknown) =>
          side.post({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32000,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
      );
    },
    /** The call's record changed: what the app lacks of it, it gets. */
    changed: give,
    /** Matter's theme changed. */
    contextChanged(context: Record<string, unknown>) {
      if (ready) notify("ui/notifications/host-context-changed", context);
    },
  };
}
