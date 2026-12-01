import { Button } from "@matter/ui";
import type { InstalledQuarkSummary } from "../sdk/desktop.ts";

// A quark the person changed, through Matter's agent, from one installed from
// a marketplace: it says what it was changed from, and when that original
// has an update, only Matter's agent brings it in, with the person deciding.

/** What a changed quark was changed from, in one line; none for any other. */
export function changedLine(quark: Pick<InstalledQuarkSummary, "source">): string | undefined {
  const { source } = quark;
  return source.kind === "folder" && source.upstream
    ? `Your version of ${source.upstream.title} ${source.upstream.version}`
    : undefined;
}

/** What the person asks Matter's agent, to bring a changed quark's update in. */
export function bringInRequest(quark: InstalledQuarkSummary): string {
  const version = quark.upstreamUpdate?.version;
  return `Bring the update of ${quark.title}${version ? ` (${version})` : ""} into my version. Tell me what the update brings and what it would change of mine, keep my changes unless I say otherwise, and take from it only what I agree to.`;
}

/** The line under the button: who decides. */
export const BRING_IN_LINE = "Choose which changes to take from the update.";

/** The button that asks Matter's agent to bring a changed quark's update in. */
export function BringInButton({
  quark,
  onAsk,
}: {
  quark: InstalledQuarkSummary;
  onAsk: (draft: string) => void;
}) {
  return (
    <Button
      size="sm"
      aria-label={`Ask Matter to add ${quark.title}'s update`}
      onClick={() => onAsk(bringInRequest(quark))}
    >
      Ask Matter to add the update
    </Button>
  );
}
