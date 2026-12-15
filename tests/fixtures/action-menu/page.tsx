// A window's body with rows that each open the kit's action menu, drawn in
// the window's layer as Matter's frame gives it.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { WindowFrameContext } from "../../../src/ui/frame.tsx";
import { ActionMenu, type MenuGroups, useActionMenu } from "../../../src/ui/index.tsx";
import "../../../src/renderer/index.css";

const chosen: string[] = [];
(window as unknown as { chosen: string[] }).chosen = chosen;

function Row({ name }: { name: string }) {
  const menu = useActionMenu();
  const pick = (what: string) => () => chosen.push(`${name}: ${what}`);
  const groups: MenuGroups = [
    [
      { label: "Pin", icon: "pin", onSelect: pick("Pin") },
      {
        kind: "submenu",
        label: "Snooze",
        icon: "clock",
        groups: [
          [
            { label: "For an hour", onSelect: pick("For an hour") },
            { label: "For three hours", onSelect: pick("For three hours") },
            { label: "Until tomorrow", onSelect: pick("Until tomorrow") },
            { label: "Until next week", onSelect: pick("Until next week") },
          ],
        ],
      },
      { label: "Settle", icon: "check", onSelect: pick("Settle") },
    ],
    [
      { label: "Rename…", icon: "pencil", onSelect: pick("Rename…") },
      { label: "Generate name", icon: "naming", onSelect: pick("Generate name") },
    ],
    [{ label: "Delete…", icon: "delete", danger: true, onSelect: pick("Delete…") }],
  ];
  return (
    <li {...menu.target} className="proof-row">
      <button type="button" className="proof-link">
        {name}
      </button>
      <ActionMenu menu={menu} label={`More for ${name}`} groups={groups} />
    </li>
  );
}

function WrappedRow() {
  const menu = useActionMenu();
  const pick = (what: string) => () => chosen.push(`Wrapped: ${what}`);
  const groups: MenuGroups = [
    [
      {
        label: "Pause",
        icon: "stop",
        detail: "Runs again once resumed by you",
        onSelect: pick("Pause"),
      },
      { label: "Rename…", icon: "pencil", onSelect: pick("Rename…") },
      { label: "Delete…", icon: "delete", danger: true, onSelect: pick("Delete…") },
    ],
  ];
  return (
    <li {...menu.target} className="proof-row">
      <button type="button" className="proof-link">
        Wrapped
      </button>
      <ActionMenu menu={menu} label="More for Wrapped" groups={groups} />
    </li>
  );
}

function Page() {
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const frame = {
    active: true,
    inSight: true,
    command: () => () => {},
    keysOf: () => undefined,
    sidebar: { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} },
    endPanel: { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} },
    showActions: () => () => {},
    dialogs: body && layer ? { body, layer } : null,
    showAsk: () => () => {},
  };
  return (
    <WindowFrameContext.Provider value={frame}>
      <div ref={setBody} className="proof-body">
        <ul className="proof-top">
          <Row name="First" />
          <Row name="Second" />
          <WrappedRow />
        </ul>
        <ul className="proof-corner">
          <Row name="Corner" />
        </ul>
      </div>
      <div ref={setLayer} className="proof-layer" />
    </WindowFrameContext.Provider>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<Page />);
