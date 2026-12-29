// What the Electron tests that drive Matter's real page over DevTools share.
import type { ChildProcess } from "node:child_process";
import { onTestFinished } from "vitest";
import { groupOf } from "../src/process-group.ts";

/** One DevTools connection, to the browser: `send` asks it, on a page's
 * session when given one, and `next` waits for an event it sends. */
async function devtools(url: string) {
  const socket = new WebSocket(url);
  await new Promise((opened) => socket.addEventListener("open", opened, { once: true }));
  let id = 0;
  const answers = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  const waiting: { method: string; heard: (params: never) => void }[] = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.id !== undefined) return answers.get(message.id)?.(message);
    for (const each of waiting.filter(({ method }) => method === message.method))
      each.heard(message.params as never);
  });
  return {
    send: async (method: string, params: object = {}, sessionId?: string) => {
      const asked = ++id;
      const message = await new Promise<{ result?: unknown; error?: unknown }>((answered) => {
        answers.set(asked, answered);
        socket.send(JSON.stringify({ id: asked, method, params, sessionId }));
      });
      if (message.error) throw new Error(JSON.stringify(message.error));
      return message.result as Record<string, unknown>;
    },
    /** Each `method` event until `found` takes one. */
    until: <P>(method: string, found: (params: P) => boolean) =>
      new Promise<P>((resolve) => {
        const each = {
          method,
          heard: (params: P) => {
            if (!found(params)) return;
            waiting.splice(waiting.indexOf(each), 1);
            resolve(params);
          },
        };
        waiting.push(each);
      }),
    close: () => socket.close(),
  };
}

/** The page at `address` of `child`, an Electron started with
 * `--remote-debugging-port=0`, once its window shows it. The test's end ends
 * `child`'s group; `output.said` is what it wrote to stderr. */
export async function pageOf(child: ChildProcess, address: string) {
  const group = groupOf(child);
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) await group.kill();
  });
  const output = { said: "" };
  const browser = await new Promise<string>((found, failed) => {
    child.stderr?.on("data", (chunk) => {
      output.said += chunk;
      const url = /DevTools listening on (ws:\/\/\S+)/.exec(output.said)?.[1];
      if (url) found(url);
    });
    child.once("exit", (code) => failed(new Error(`Electron ended (${code}): ${output.said}`)));
  });
  const cdp = await devtools(browser);
  onTestFinished(() => cdp.close());

  type Target = { targetInfo: { targetId: string; type: string; url: string } };
  const ours = ({ targetInfo }: Target) => targetInfo.type === "page" && targetInfo.url === address;
  const shown = Promise.race([
    cdp.until<Target>("Target.targetInfoChanged", ours),
    cdp.until<Target>("Target.targetCreated", ours),
  ]);
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const target = (await shown).targetInfo.targetId;
  const { sessionId } = (await cdp.send("Target.attachToTarget", {
    targetId: target,
    flatten: true,
  })) as { sessionId: string };
  const evaluate = async (expression: string) => {
    const { result, exceptionDetails } = (await cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    )) as { result: { value: unknown }; exceptionDetails?: unknown };
    if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
    return result.value;
  };
  return { output, cdp, target, sessionId, evaluate };
}

/** Matter drawn in the page: what it shows once it drew Matter, or why it
 * couldn't, and whether its bridge reads the snapshot. */
export const DRAWN = `new Promise((done) => {
      const watch = () => {
      const root = document.getElementById("root");
      const look = () => {
        // The startup line (index.html) shows until the page draws Matter or
        // why it couldn't, which takes the root's place; a waiting line of
        // Matter's own is drawn, so it isn't one.
        if (!root.firstElementChild || root.querySelector(".matter-startup")) return;
        observer.disconnect();
        done({
          failed: root.querySelector('.matter-plain [role="alert"]')?.textContent ?? null,
          bridged: typeof window.matter?.state === "function" && typeof window.matterAgent === "object",
          reads: window.matter?.appearance?.snapshot?.appearance !== undefined,
        });
      };
      const observer = new MutationObserver(look);
      observer.observe(root, { childList: true });
      look();
      };
      if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", watch, { once: true });
      else watch();
    })`;
