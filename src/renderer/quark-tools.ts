import type { QuarkDescriptor } from "../sdk/contracts.ts";
import type { QuarkTool } from "../ui/conversation/tool-steps.ts";

/** The installed quarks' tools by the exact names Matter serves them under,
 * each with its operation's title, its quark's title and icon, and whom its
 * pictures are for when its tool says (`picturesFor`). */
export function quarkToolIndex(quarks: readonly QuarkDescriptor[]): ReadonlyMap<string, QuarkTool> {
  return new Map(
    quarks.flatMap((quark) =>
      quark.manifest.operations.map(
        (operation) =>
          [
            operation.name,
            {
              title: operation.title,
              quark: quark.manifest.title,
              installation: quark.installation,
              icon: quark.iconUrl,
              ...(operation.picturesFor ? { picturesFor: operation.picturesFor } : {}),
            },
          ] as const,
      ),
    ),
  );
}

/** Whether two indexes name every tool alike, so the older can stay. */
export function sameIndex(
  a: ReadonlyMap<string, QuarkTool>,
  b: ReadonlyMap<string, QuarkTool>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [name, tool] of a) {
    const other = b.get(name);
    if (
      other?.title !== tool.title ||
      other.quark !== tool.quark ||
      other.installation !== tool.installation ||
      other.icon !== tool.icon ||
      other.picturesFor !== tool.picturesFor
    )
      return false;
  }
  return true;
}
