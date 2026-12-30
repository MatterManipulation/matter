// The shared parts as a quark's window draws them, measured at the desk and
// in the hand.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { type GluonHost, GluonHostContext } from "../../../src/ui/gluons/host.ts";
import {
  Button,
  GluonList,
  Icon,
  MenuField,
  SearchField,
  Segmented,
  SettingRow,
  SettingsCard,
  Switch,
  TextAreaField,
  TextField,
  WindowDock,
} from "../../../src/ui/index.tsx";
import "../../../src/renderer/index.css";
import { HandFrame } from "../../hand-frame.tsx";

const noop = () => {};
const thread = {
  quark: { id: "code", installation: "code", title: "Code" },
  kind: "thread",
  id: "a",
  title: "Back off",
};
const gluons = {
  iconOf: () => "",
  onIcons: () => noop,
  watch: (_: unknown, hear: (showing: object) => void) => {
    hear({ state: "live", title: thread.title, needsYou: false });
    return noop;
  },
} as unknown as GluonHost;
const host = document.body.appendChild(document.createElement("div"));
host.className = "app-root";
// The bar's edge, whose colour the look's own page sets: without one it has no edge to measure.
host.style.setProperty("--matter-glass-edge", "gray");
flushSync(() =>
  createRoot(host).render(
    <>
      <Button className="regular">Save</Button>
      <Button className="small" size="sm">
        Save
      </Button>
      <Button className="glyph" icon={<Icon name="more" />} aria-label="More" />
      <div data-before-hand="">
        <Button className="older-glyph" icon={<Icon name="more" />} aria-label="More" />
      </div>
      <TextField aria-label="Name" defaultValue="Ada" />
      <TextAreaField aria-label="Words" rows={1} />
      <SearchField label="Search" value="" onValue={noop} />
      <Segmented
        label="Side"
        value="a"
        options={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ]}
        onChange={noop}
      />
      <SettingsCard title="Group">
        <SettingRow name="On">
          <Switch label="On" checked onChange={noop} />
        </SettingRow>
        <SettingRow name="Format">
          <MenuField
            label="Format"
            value="a"
            options={[{ value: "a", label: "Automatic" }]}
            onChange={noop}
          />
        </SettingRow>
      </SettingsCard>
      <GluonHostContext.Provider value={gluons}>
        <GluonList label="Gluons" listKey="held" held={[thread]} onChange={noop} />
      </GluonHostContext.Provider>
      <HandFrame hand>
        <WindowDock label="Comment" lead={{ label: "Send", icon: "arrowUp", onSelect: noop }}>
          <textarea className="comment" aria-label="Comment" />
        </WindowDock>
      </HandFrame>
      <div className="matter-conversation">
        <div className="conversation-user-text">
          <div className="matter-conversation conversation-md">
            <p>Hello</p>
          </div>
        </div>
      </div>
    </>,
  ),
);

const height = (selector: string) => {
  const part = host.querySelector(selector);
  if (!part) throw new Error(`No ${selector}`);
  return Math.round(part.getBoundingClientRect().height * 10) / 10;
};
/** How tall the bar's pill is with `lines` in it, and how far its act is over its foot. */
const pill = (lines: number) => {
  const words = host.querySelector<HTMLTextAreaElement>(".comment");
  const act = host.querySelector(".matter-dock-lead button");
  const field = words?.parentElement;
  if (!words || !field || !act) throw new Error("No bar");
  words.value = Array(lines).fill("word").join("\n");
  const { height, bottom } = field.getBoundingClientRect();
  return [height, bottom - act.getBoundingClientRect().bottom];
};
const wide = (selector: string) => host.querySelector(selector)?.getBoundingClientRect().width;
const size = (selector: string) => {
  const part = host.querySelector(selector);
  if (!part) throw new Error(`No ${selector}`);
  return getComputedStyle(part).fontSize;
};
Object.assign(window, {
  measured: (hand: boolean) => {
    document.documentElement.toggleAttribute("data-hand", hand);
    host.toggleAttribute("data-hand", hand);
    const row = host.querySelectorAll(".matter-setting")[1]?.getBoundingClientRect();
    const card = host.querySelector(".matter-settings-rows");
    const toggle = host.querySelector(".matter-switch");
    if (!row || !card || !toggle) throw new Error("Not drawn");
    const box = toggle.getBoundingClientRect();
    return {
      regular: height(".regular"),
      small: height(".small"),
      glyphs: [wide(".glyph"), wide(".older-glyph")],
      field: height("input.matter-field"),
      area: height("textarea.matter-field"),
      search: height(".matter-search"),
      segment: height(".matter-segmented label"),
      switch: [box.width, box.height],
      // A press just over the switch is still its own.
      over: document.elementFromPoint(box.left + 10, box.top - 5) === toggle,
      row: row.height,
      // A press on the row's name opens its menu.
      whole:
        document.elementFromPoint(row.left + 30, row.top + row.height / 2) ===
        host.querySelector(".matter-menu-button"),
      edge: getComputedStyle(card).borderTopWidth,
      gluon: [height(".matter-gluon-row"), height(".matter-gluon-tool")],
      heading: size(".matter-gluons-heading"),
      message: size(".conversation-user-text p"),
      // Held, a button's words are selected but in the hand.
      selects: getComputedStyle(host.querySelector(".regular") ?? host).userSelect,
      // The bar is the hand's alone.
      pills: hand ? [1, 3, 9].map(pill) : [],
    };
  },
});
