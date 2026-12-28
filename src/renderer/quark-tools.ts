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
