// Matter's page with a box whose agent's picker and its menus open, and a page
// with a thing's action menu and a menu field at its foot and its edges.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../../../src/sdk/contracts.ts";
import { defineUi } from "../../../src/sdk/ui.ts";
import { AgentPicker } from "../../../src/ui/conversation/AgentPicker.tsx";
import { ActionMenu, MenuField, useActionMenu } from "../../../src/ui/index.tsx";
import { computer, views } from "../../spans-fixture.tsx";
import { HERE, quarkWindow } from "../../window-fixture.ts";
import "../../../src/renderer/index.css";

const noop = () => {};
const MODELS = Array.from({ length: 13 }, (_, at) => ({
  value: `m${at}`,
  name: `Model ${at}`,
}));
const EFFORTS = ["Low", "Medium", "High", "Extra high", "Max"];
const MODES = [
  {
    value: "own",
    name: "Works on its own",
    description: "Does anything you can on this computer, without asking.",
  },
  {
    value: "decides",
    name: "Decides when to ask",
    description: "Judges each step itself: most go ahead, some ask you, some it stops.",
  },
  {
    value: "asks",
    name: "Asks before each change",
    description: "Reads on its own, and asks before it changes anything.",
  },
  { value: "plan", name: "Plan", description: "Reads and plans, and changes nothing." },
];

function Picker() {
  return (
    <div className="matter-conversation conversation-composer" style={{ height: 100 }}>
      <div className="conversation-composer-bar">
        <AgentPicker
          engine={{ value: "claude" }}
          options={[
            { id: "model", name: "Model", value: "m10", values: MODELS },
            {
              id: "effort",
              name: "Effort",
              value: "low",
              values: EFFORTS.map((name) => ({ value: name.toLowerCase(), name })),
            },
          ]}
          permissions={{ value: "asks", values: MODES, onPick: async () => {} }}
          onRestart={noop}
          onOption={async () => {}}
          onEngine={async () => {}}
        />
      </div>
    </div>
  );
}

function Things() {
  const menu = useActionMenu();
  const actions = Array.from({ length: 5 }, (_, at) => ({
    id: `${at}`,
    label: `Act ${at}`,
    onSelect: noop,
  }));
  return (
    <div style={{ position: "absolute", inset: "auto 0 100px 0", padding: "0 4px" }}>
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <MenuField
          label="Colour"
          value="0"
          options={Array.from({ length: 6 }, (_, at) => ({ value: `${at}`, label: `C ${at}` }))}
          onChange={noop}
        />
        <button type="button" id="thing" {...menu.button}>
          …
        </button>
      </div>
      <ActionMenu menu={menu} label="Thing" groups={[actions]} />
    </div>
  );
}

let place: (at: "foot" | "start" | "things") => void = noop;
function Home() {
  const [at, setAt] = useState<"foot" | "start" | "things">("foot");
  place = setAt;
  return (
    <div
      className="matter-conversation"
      style={{ position: "relative", height: "100%", containerType: "size" }}
    >
      {at === "things" ? (
        <Things />
      ) : (
        <div
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            ...(at === "foot" ? { bottom: 60 } : { top: "42%" }),
          }}
        >
          <Picker />
        </div>
      )}
    </div>
  );
}
const board = (): QuarkUiModule => ({
  default: defineUi({ views, components: { home: Home, item: Home } }),
});
const mac = computer(HERE, "mac", []);
localStorage.clear();
saveArea(started([quarkWindow("board", 1, HERE)]));
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <MatterApp bridge={mac.matter} agentBridge={mac.agent} loadQuark={async () => board()} />,
);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const settle = async () => {
  for (let at = 0; at < 30; at++) await frame();
};
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const box = (element: Element | null | undefined) => {
  if (!element) return undefined;
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};
const press = async (element: HTMLElement | null | undefined) => {
  element?.click();
  await settle();
};
const INSETS = { top: 26, right: 20, bottom: 48, left: 24 };
const insets = (on: boolean) => {
  for (const [side, px] of Object.entries(INSETS))
    document.documentElement.style.setProperty(`--matter-inset-${side}`, `${on ? px : 0}px`);
};
const picker = () => {
  const sheet = find(".conversation-picker-menu");
  const rows = all('[aria-label="Model"] .conversation-picker-row').map((each) =>
    each.getBoundingClientRect(),
  );
  const list = find('.conversation-picker-values[aria-label="Model"]')?.getBoundingClientRect();
  const picked = find('[aria-label="Model"] [aria-checked="true"]')?.getBoundingClientRect();
  return {
    sheet: box(sheet),
    pill: box(find(".window-pill")),
    box: box(find(".conversation-composer")),
    whole: list && rows.filter((each) => each.top >= list.top && each.bottom <= list.bottom).length,
    pickedSeen: !!list && !!picked && picked.top >= list.top && picked.bottom <= list.bottom,
  };
};

Object.assign(window, {
  place: (at: "foot" | "start" | "things") => place(at),
  scenes: async () => {
    while (!find(".conversation-picker-toggle")) await frame();
    await settle();
    return { insets: INSETS };
  },
  wants: [
    [320, 640],
    [360, 780],
    [780, 360],
  ],
  sized: async (width: number, height: number) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    insets(true);
    await settle();
    const opened = async (at: "foot" | "start") => {
      place(at);
      await settle();
      await press(find(".conversation-picker-toggle"));
      return picker();
    };
    const foot = await opened("foot");
    const choice = find('button[aria-label="Permissions"]');
    await press(choice);
    const menu = find('.conversation-menu[aria-label="Permissions"]');
    const permissions = {
      menu: box(menu),
      button: box(choice),
      scrolls: !!menu && menu.scrollHeight > menu.clientHeight + 1,
      rows: [...(menu?.querySelectorAll<HTMLElement>(".matter-menu-item") ?? [])].map((each) => ({
        ...box(each),
        // Its words lie within it.
        within: each.scrollHeight <= each.clientHeight + 1,
        name: box(each.querySelector(".matter-menu-name")),
        line: box(each.querySelector(".matter-menu-description")),
      })),
    };
    await press(choice);
    await press(find(".conversation-picker-toggle"));
    const start = await opened("start");
    await press(find(".conversation-picker-toggle"));
    place("things");
    await settle();
    await press(find("#thing"));
    const thing = box(find(".matter-action-menus > *"));
    await press(find("#thing"));
    await press(find(".matter-menu-field .matter-menu-button"));
    const field = box(find(".matter-menu-field > .matter-menu"));
    await press(find(".matter-menu-field .matter-menu-button"));
    place("foot");
    insets(false);
    await settle();
    return { page: { width, height }, foot, permissions, start, thing, field };
  },
});
