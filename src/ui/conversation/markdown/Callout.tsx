import type { ReactNode } from "react";
import { Icon } from "../../icons.tsx";
import type { Callout as Kind } from "./syntax.ts";

const TITLE: Record<Kind, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

/** A callout (`> [!WARNING]`): its kind's mark and title, then what it says,
 * in the kind's colour. */
export function Callout({ kind, children }: { kind: Kind; children: ReactNode }) {
  return (
    <div className="conversation-callout" data-kind={kind} role="note">
      <div className="conversation-callout-title">
        <Icon name={kind} />
        {TITLE[kind]}
      </div>
      {children}
    </div>
  );
}
