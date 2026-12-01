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
