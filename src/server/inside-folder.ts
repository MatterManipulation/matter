import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";

/** The conversation's folder is gone: which, and what the system said, is its report. */
export class FolderMissing extends matterFailure<FolderMissing>()("FOLDER_MISSING", {
  fields: { report: Schema.String },
  message: "This conversation's folder isn't there",
}) {}
class FileMissing extends matterFailure<FileMissing>()("FILE_MISSING", {
  message: "That file isn't there any more",
}) {}
class FileOutside extends matterFailure<FileOutside>()("FILE_OUTSIDE", {
  message: "That file isn't in this conversation's folder",
}) {}

/** `path`, as the system names it, when it is `folder` or inside it, links
 * resolved, so none leads out; otherwise `FILE_OUTSIDE`. A relative path is
 * read from `folder`, as an answer names a file of the folder its agent works in. */
export function insideFolder(folder: string, path: string): string {
  const root = realPath(folder, () => {
    throw new FolderMissing({ report: folder });
  });
  const real = realPath(resolve(folder, path), () => {
    throw new FileMissing();
  });
  const within = relative(root, real);
  if (within.startsWith("..") || isAbsolute(within)) throw new FileOutside();
  return real;
}

function realPath(path: string, missing: () => never): string {
  try {
    return realpathSync.native(path);
  } catch {
    return missing();
  }
}
