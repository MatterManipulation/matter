import { randomUUID } from "node:crypto";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { makeFile, makeFolder, removeFolder } from "../home/file.ts";
import { safeName } from "./attachments.ts";

/**
 * A file dropped or pasted on a quark's window away from this computer, kept
 * here as a new copy at `received/<id>/<name>`, its name made safe as an
 * attachment's: the path the quark is handed. Nothing is replaced, and a copy
 * stays until the person removes it, since a quark may keep its path (a
 * project's files). One that fails to be written leaves no folder behind.
 */
export const receiveFile = Effect.fn("receiveFile")(function* (
  home: string,
  name: string,
  bytes: Uint8Array,
) {
  const folder = join(home, "received", randomUUID());
  const path = join(folder, safeName(name));
  yield* makeFolder(folder);
  yield* makeFile(path, bytes).pipe(Effect.tapError(() => Effect.ignore(removeFolder(folder))));
  return { path };
});
