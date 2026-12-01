import { Button, ProblemNotice } from "@matter/ui";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { AgentBridge, AppOpened } from "../agent/bridge.ts";
import { appDocumentUrl } from "../contract/app-frames.ts";
import type { AgentEntry } from "../sdk/agent-entries.ts";
import type { ConversationAddress } from "../sdk/conversations.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { hostVariables } from "../sdk/mcp-apps.ts";
import { useMatterVariables } from "../sdk/use-matter-variables.ts";
import { useOnScreen } from "../ui/on-screen.ts";
import { type AppCall, appHost } from "./mcp-app-host.ts";

type ToolEntry = Extract<AgentEntry, { kind: "tool" }>;
type AppTool = ToolEntry & { app: NonNullable<ToolEntry["app"]> };

/** How tall an app's frame starts, before it says, and the tallest it grows. */
const FIRST_HEIGHT = 160;
const TALLEST = 640;

/** What the call gives its app now, from its record: its arguments when kept
 * whole, and its result, the server's own, or else its output, once it ended. */
function appCallOf(call: ToolEntry): AppCall {
  let input: Record<string, unknown> | undefined;
  const whole = call.input !== undefined && (call.inputChars ?? 0) <= call.input.length;
  try {
    const parsed: unknown = whole && call.input ? JSON.parse(call.input) : undefined;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      input = parsed as Record<string, unknown>;
  } catch {
    input = undefined;
  }
  const ended = call.status === "completed" || call.status === "failed";
  const result =
    call.app?.result ??
    (ended
      ? {
          content: [{ type: "text", text: call.output ?? "" }],
          ...(call.status === "failed" ? { isError: true } : {}),
        }
      : undefined);
  return {
    ...(input ? { input } : {}),
    ...(result === undefined ? {} : { result }),
    ...(call.status === "cancelled" || call.status === "interrupted" || call.status === "declined"
      ? { cancelled: true }
      : {}),
  };
}

/** Whether `element` has come on screen, and stays so once it has: an app
 * opens only where the person can see it. Without a way to tell, it has. */
function useSeen(element: HTMLElement | null): boolean {
  const [seen, setSeen] = useState(false);
  const onScreen = useOnScreen(seen ? null : element);
  if (onScreen && !seen) setSeen(true);
  return seen || onScreen;
}

/** Matter's theme, and the rest of the host context the standard names. */
function contextOf(variables: Readonly<Record<string, string>>): Record<string, unknown> {
  return {
    theme: variables["color-scheme"] === "dark" ? "dark" : "light",
    styles: { variables: hostVariables(variables) },
    displayMode: "inline",
    availableDisplayModes: ["inline"],
    platform: "desktop",
    locale: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

type Opening =
  | { state: "opening" }
  | { state: "open"; opened: AppOpened }
  | { state: "failed"; problem: Problem };

/**
 * An MCP server's app, under the call that showed it: its document in a
 * frame of its own, which runs its scripts but shares no origin with Matter,
 * loads only what its resource declared, and is as tall as the app says, up
 * to a cap. Its server's tools are its alone to call, through the engine
 * and session that read its document, as the conversation's mode lets them.
 */
export function McpAppFrame({
  call,
  owner,
  apps,
  documents,
  openLink,
}: {
  call: AppTool;
  owner: ConversationAddress;
  apps: AgentBridge["apps"];
  /** Where app documents are served (`Served`, `start.ts`). */
  documents: string;
  openLink(url: string): Promise<void>;
}) {
  const { server } = call.app;
  const callId = call.id;
  const [holder, setHolder] = useState<HTMLDivElement | null>(null);
  const seen = useSeen(holder);
  const [opening, setOpening] = useState<Opening>({ state: "opening" });
  /** Try again's count: each opens the app anew, and a frame that goes ends the one under
   * way, as it ends the first. */
  const [attempt, setAttempt] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(FIRST_HEIGHT);
  const variables = useMatterVariables();
  const host = useRef<ReturnType<typeof appHost> | undefined>(undefined);
  // What Matter's page gives the frame now: a new bridge or link opener, as
  // an update elsewhere draws it again with, reaches the open app unclosed.
  const openApp = useEffectEvent((id: string) => apps.open(owner, id));
  const closeApp = useEffectEvent((document: string) => apps.close(document));
  const callApp = useEffectEvent((document: string, name: string, args: Record<string, unknown>) =>
    apps.call(document, name, args),
  );
  const openUrl = useEffectEvent((url: string) => openLink(url));
  const record = useEffectEvent(() => appCallOf(call));
  const context = useEffectEvent(() => contextOf(variables));

  useEffect(() => {
    if (!seen) return;
    let current = true;
    setOpening({ state: "opening" });
    openApp(callId).then(
      (reply) => {
        if (!reply.ok) return current && setOpening({ state: "failed", problem: reply.problem });
        if (!current) return void closeApp(reply.value.document);
        setOpening({ state: "open", opened: reply.value });
      },
      (error: unknown) => current && setOpening({ state: "failed", problem: problemOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [seen, callId, attempt]);

  const opened = opening.state === "open" ? opening.opened : undefined;
  // A new document is a new app, which starts its conversation with Matter
  // afresh; the one before closes. Nothing else closes it but the frame's end.
  useEffect(() => {
    if (!opened) return;
    const { document } = opened;
    const app = appHost({
      post: (message) => frame.current?.contentWindow?.postMessage(message, "*"),
      call: () => record(),
      // One message of the app's is one call, sent once: whatever answers it
      // is the app's to hear, and only the app calls again.
      callTool: async (name, args) => {
        const reply = await callApp(document, name, args);
        if (reply.ok) return reply.value;
        throw new Error(reply.problem.message);
      },
      openLink: (url) => openUrl(url),
      resized: (measured) => setHeight(Math.min(TALLEST, Math.ceil(measured))),
      context: () => context(),
    });
    host.current = app;
    const heard = (event: MessageEvent) => {
      if (frame.current && event.source === frame.current.contentWindow) app.receive(event.data);
    };
    window.addEventListener("message", heard);
    return () => {
      window.removeEventListener("message", heard);
      host.current = undefined;
      void closeApp(document);
    };
  }, [opened]);
  // What the app lacks of its call, it gets as the record changes.
  useEffect(() => host.current?.changed());
  useEffect(() => host.current?.contextChanged(contextOf(variables)), [variables]);

  return (
    <div ref={setHolder} className="conversation-app-holder">
      {opening.state === "opening" && (
        <p className="conversation-card-state" role="status">
          Opening {server}'s app…
        </p>
      )}
      {opening.state === "failed" && (
        <div className="conversation-app-ask">
          <ProblemNotice problem={opening.problem} />
          <Button
            size="xs"
            aria-label={`Try again to open ${server}'s app`}
            onClick={() => setAttempt((count) => count + 1)}
          >
            Try again
          </Button>
        </div>
      )}
      {opened && (
        <iframe
          ref={frame}
          title={`${server}'s app`}
          src={appDocumentUrl(documents, opened.document)}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="conversation-app-frame"
          data-border={opened.prefersBorder ? "" : undefined}
          style={{ height }}
        />
      )}
    </div>
  );
}
