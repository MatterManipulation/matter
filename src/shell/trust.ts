/** The window whose main frame is Matter's own page. */
interface TrustedWindow {
  webContents: { mainFrame: unknown };
}
/** The parts of an IPC event that say who sent it. */
export interface IpcSender {
  sender: unknown;
  senderFrame: { url: string } | null;
}

/** Every native request passes this first: only Matter's own page, in the
 * window's main frame, may call. Quark renderers are trusted code in that same
 * frame; MCP and the quark host have no route here at all. */
export function trustedSender(window: () => TrustedWindow | undefined) {
  return (event: IpcSender) => {
    const current = window();
    if (
      !current ||
      event.sender !== current.webContents ||
      event.senderFrame !== current.webContents.mainFrame ||
      !isMatterPage(event.senderFrame?.url)
    )
      throw new Error("Untrusted desktop request");
  };
}

/** Whether `url` is Matter's own page, whatever `#fragment` follows it: a
 * fragment changes no document, and the page moves to one of its own. */
export function isMatterPage(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const page = new URL(url);
    page.hash = "";
    return page.href === "app://matter/index.html";
  } catch {
    return false;
  }
}

/** Whether `url` is of Matter's own origin, `app://matter`, however Electron
 * writes it: a page, an origin (`app://matter/`), or a referrer. */
export function isMatterOrigin(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "app:" && parsed.host === "matter";
  } catch {
    return false;
  }
}
