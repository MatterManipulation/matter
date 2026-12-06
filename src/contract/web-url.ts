/** A web address the person's browser may open: http or https, with no
 * credentials in it; undefined for anything else, which Matter never opens. */
export function webUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** The schemes of the editors that open another computer's folder over
 * SSH, as T3 Code lists them (packages/contracts/src/editor.ts, MIT,
 * © T3 Tools Inc.): VS Code's family, Zed, and JetBrains Gateway. */
const EDITOR_SCHEMES = [
  "vscode:",
  "vscode-insiders:",
  "vscodium:",
  "cursor:",
  "zed:",
  "jetbrains:",
];

/** Zed's link names `[user@]host` in its path, with no password or port. */
const ZED_SSH_PATH = /^\/(?:[^/@:]+@)?[^/@:]+\/.*$/;

/**
 * A link that opens a folder or file of another computer over SSH in an
 * editor on this one, in exactly the shape T3 Code's desktop lets through
 * (apps/desktop/src/electron/ElectronShell.ts, `isRemoteEditorUrl`):
 * Remote-SSH's `vscode-remote/ssh-remote+…`, Zed's `ssh/…` and JetBrains
 * Gateway's `gateway/ssh/environment?h=…`, never a whole scheme, and no
 * credentials in it; undefined for anything else.
 */
export function editorLink(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    const fits =
      EDITOR_SCHEMES.includes(url.protocol) &&
      !url.username &&
      !url.password &&
      (url.protocol === "zed:"
        ? url.host === "ssh" && ZED_SSH_PATH.test(url.pathname)
        : url.protocol === "jetbrains:"
          ? url.host === "gateway" &&
            url.pathname === "/ssh/environment" &&
            (url.searchParams.get("h") ?? "").length > 0
          : url.host === "vscode-remote" &&
            url.pathname.startsWith("/ssh-remote+") &&
            url.pathname.length > "/ssh-remote+".length);
    return fits ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Chrome's PDF viewer, which Electron builds in: a PDF in a frame draws in its page. */
const PDF_VIEWER = "mhjfbmdgcfjbbpaeojofohoefgiehjai";

/** Where a frame in Matter's window may go: a page it makes itself (`about:`,
 * `data:`, `blob:`), a file of the disk or the PDF viewer drawing one. Never
 * the web, which Matter's page would have to guard against as a browser does,
 * nor Matter's own page, nor another scheme, which would open an app. */
export function framePlace(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      ["about:", "data:", "blob:"].includes(url.protocol) ||
      (url.protocol === "app:" && url.host === "files") ||
      (url.protocol === "chrome-extension:" && url.host === PDF_VIEWER)
    );
  } catch {
    return false;
  }
}
