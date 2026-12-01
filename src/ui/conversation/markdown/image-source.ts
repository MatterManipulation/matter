/** Where an answer's image comes from, which says how it may load: a web
 * address (`remote`) and a `data:` image load in the page; a `local` one (a
 * `file:` address, or an absolute or relative path) only through the
 * conversation's host, never by path from the page; any other address
 * (Matter's own `app:` among them) is `refused`. */
export type ImageSource = "remote" | "data" | "local" | "refused";

/** A Windows drive's path, whose letter would otherwise read as a scheme. */
const DRIVE = /^[A-Za-z]:[\\/]/;
const SCHEME = /^([A-Za-z][A-Za-z\d+.-]*):/;

export function imageSource(src: string): ImageSource {
  if (src.trim() === "" || src.includes("\0")) return "refused";
  const scheme = DRIVE.test(src) ? undefined : SCHEME.exec(src)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https") return "remote";
  if (scheme === "data") return /^data:image\//i.test(src) ? "data" : "refused";
  // A protocol-relative address would name a host, not a file.
  if ((scheme !== undefined && scheme !== "file") || src.startsWith("//")) return "refused";
  return "local";
}
