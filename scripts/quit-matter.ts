import { execFileSync } from "node:child_process";

/** How long the DevTools endpoint may take to answer before the system's way is asked instead. */
const DEVTOOLS_MS = 5_000;

/** The browser target's socket on `port`, which Chromium names at `/json/version`:
 * only one on 127.0.0.1 at that port, never an address it would send us elsewhere. */
async function browserSocket(port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(DEVTOOLS_MS),
  });
  const { webSocketDebuggerUrl } = (await response.json()) as { webSocketDebuggerUrl?: unknown };
  if (
    typeof webSocketDebuggerUrl !== "string" ||
    !webSocketDebuggerUrl.startsWith(`ws://127.0.0.1:${port}/devtools/browser/`)
  )
    throw new Error(`DevTools on port ${port} named no browser socket of its own`);
  return webSocketDebuggerUrl;
}

/** Sends `request` once on the socket at `url` and closes it, if `still()`
 * holds once the socket is open: Electron answers `Browser.close` with no reply
 * of its own, so nothing is awaited but the send. Answers whether it sent. */
function sendOnce(url: string, request: object, still: () => boolean): Promise<boolean> {
  return new Promise((sent, failed) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.close();
      failed(new Error(`DevTools at ${url} didn't open`));
    }, DEVTOOLS_MS);
    socket.onopen = () => {
      clearTimeout(timer);
      const sending = still();
      if (sending) socket.send(JSON.stringify(request));
      socket.close();
      sent(sending);
    };
    socket.onerror = () => {
      clearTimeout(timer);
      failed(new Error(`DevTools at ${url} didn't open`));
    };
  });
}

/**
 * Asks a Matter a script started to quit, as a person's quit does, with or
 * without a desktop. Where it was started with a DevTools port, over that
 * connection: the browser's own `Browser.close`, which Electron answers with
 * `Browser::Quit`, the path of `app.quit()` (`before-quit`, every window
 * closed, `will-quit`), and of SIGTERM elsewhere. Without one, the system's
 * way: SIGTERM, or on Windows a close of its windows (`taskkill /PID`), which
 * a session with no desktop, as over ssh, refuses. It only asks, never by
 * force: the caller waits for the process to end. A Matter that opens again
 * by itself starts on the same port as soon as the last one quits, so where
 * `stillRunning` is given, nothing is sent once it says `pid` is gone: a quit
 * meant for one Matter never reaches the next. Answers which way it asked, or
 * "gone".
 */
export async function askMatterToQuit(matter: {
  readonly pid: number;
  readonly port?: number | undefined;
  readonly stillRunning?: () => boolean;
}): Promise<"devtools" | "system" | "gone"> {
  const still = () => matter.stillRunning?.() !== false;
  if (matter.port !== undefined)
    try {
      const url = await browserSocket(matter.port);
      if (!still()) return "gone";
      return (await sendOnce(url, { id: 1, method: "Browser.close" }, still)) ? "devtools" : "gone";
    } catch {
      // No DevTools connection: the system's way below.
    }
  if (!still()) return "gone";
  if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(matter.pid)]);
  else process.kill(matter.pid, "SIGTERM");
  return "system";
}
