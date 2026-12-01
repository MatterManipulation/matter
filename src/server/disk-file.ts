import { realpath } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { fileResponse } from "../contract/served-file.ts";

/** A document from the disk runs as an origin of its own, with no reach into
 * another shown beside it. */
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

/**
 * A file from the person's disk, for a quark's window (`fileUrl`,
 * `src/sdk/disk.ts`), whole or by the byte range asked, so a video seeks,
 * readable by Matter's page at `page`, its origin as served. Every document
 * but a PDF opens sandboxed (Chrome's PDF viewer draws nothing in a sandbox,
 * and a PDF runs none of a page's scripts), and no web page it links to
 * learns where on the disk it is.
 */
export const diskFile = Effect.fn("DiskFile.serve")(function* (
  path: string,
  range: string | null,
  page: string,
) {
  // One file throughout: `..` after a link would otherwise mean one file to
  // the file system and another to the stream that reads it.
  const real = yield* Effect.tryPromise(() => realpath(path)).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const file = real ? yield* fileResponse(real, range) : undefined;
  if (!file) return new Response(null, { status: 404 });
  const headers = new Headers(file.headers);
  headers.set("access-control-allow-origin", page);
  headers.set("referrer-policy", "no-referrer");
  headers.set("accept-ranges", "bytes");
  if (!headers.get("content-type")?.startsWith("application/pdf"))
    headers.set("content-security-policy", SANDBOX);
  return new Response(file.body, { status: file.status, headers });
});
