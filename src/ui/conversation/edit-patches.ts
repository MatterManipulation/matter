import { parsePatch } from "diff";
import { previewLines } from "./diff-lines.ts";

/** A unified patch's file headers and changed lines. Invalid or incomplete
 * input stays raw in Details, rather than displaying a misleading edit. */
export function editPatches(input: string | undefined) {
  if (!input) return [];
  try {
    return parsePatch(input).flatMap((patch) => {
      const path = patch.newFileName === "/dev/null" ? patch.oldFileName : patch.newFileName;
      return path && patch.hunks.length ? [{ ...patch, path }] : [];
    });
  } catch {
    return [];
  }
}

/** Each hunk uses the conversation's edit preview. Gaps keep separate hunks
 * apart; a missing old side remains all added, including empty added lines. */
export function patchPreview(patch: ReturnType<typeof editPatches>[number]) {
  let at = 0;
  let end = 0;
  const rows: ReturnType<typeof previewLines> = [];
  for (const hunk of patch.hunks) {
    if (end && hunk.oldStart > end)
      rows.push({ sign: "…", omitted: hunk.oldStart - end, at: at++ });
    const lines = hunk.lines.flatMap<Parameters<typeof previewLines>[0][number]>((line) => {
      const sign = line[0];
      return sign === "+" || sign === "-" || sign === " " ? [{ sign, text: line.slice(1) }] : [];
    });
    rows.push(...previewLines(lines).map((row) => ({ ...row, at: at++ })));
    end = hunk.oldStart + hunk.oldLines;
  }
  return rows;
}
