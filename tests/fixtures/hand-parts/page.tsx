// The shared parts as a quark's window draws them, measured at the desk and
// in the hand.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  Button,
  MenuField,
  SearchField,
  Segmented,
  SettingRow,
  SettingsCard,
  Switch,
  TextAreaField,
  TextField,
} from "../../../src/ui/index.tsx";
import "../../../src/renderer/index.css";

const noop = () => {};
const host = document.body.appendChild(document.createElement("div"));
host.className = "app-root";
flushSync(() =>
  createRoot(host).render(
    <>
      <Button className="regular">Save</Button>
      <Button className="small" size="sm">
        Save
      </Button>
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
    </>,
  ),
);

const height = (selector: string) => {
  const part = host.querySelector(selector);
  if (!part) throw new Error(`No ${selector}`);
  return Math.round(part.getBoundingClientRect().height * 10) / 10;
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
    };
  },
});
