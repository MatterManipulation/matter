import { type ReactNode, useId, useState } from "react";
import { Icon } from "../../ui/icons.tsx";

/** A row that opens what it holds in place, under its title: a quark's guide
 * on its Overview, a topic of the guide to building quarks. What it holds is
 * drawn only once opened, so a part that reads as it is drawn reads then. */
export function GuideRow({ title, children }: { title: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <div className="quark-guide">
      <button
        type="button"
        className="quark-guide-toggle"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        <span className="quark-guide-title">{title}</span>
        <Icon name="chevronRight" className="quark-guide-chevron" />
      </button>
      <div id={panel} className="quark-guide-body" hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}
