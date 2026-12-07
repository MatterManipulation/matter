import { Button, StatusDot } from "@matter/ui";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import type { SaidNeed } from "../sdk/setup.ts";

export const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

export function SetupCard({
  quark,
  need,
  onSetUp,
}: {
  quark: QuarkDescriptor;
  need: SaidNeed;
  onSetUp: () => void;
}) {
  return (
    <div className="quark-setup-card" role="status">
      <StatusDot tone="warn" />
      <div className="quark-setup-text">
        Finish setting up {quark.manifest.title}
        <span>
          {sentence(need.label)}
          {need.detail ? ` ${need.detail}` : ""}
        </span>
      </div>
      <Button variant="primary" size="sm" onClick={onSetUp}>
        Set up
      </Button>
    </div>
  );
}
