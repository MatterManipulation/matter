import { expect, test } from "vitest";
import {
  changedSettings,
  isChanged,
  type SettingsHit,
  type SettingValues,
  searchSettings,
  settingOf,
  unknownSettings,
  withDefaults,
} from "../src/renderer/settings/catalog.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";

const AT_DEFAULTS: SettingValues = {
  view: {},
  agents: {},
  appearance: DEFAULT_APPEARANCE,
  dictationKey: "either",
  seeWindows: true,
  changeLook: true,
};

const named = (hits: readonly SettingsHit[]) =>
  hits.map((hit) => (hit.kind === "setting" ? hit.setting.name : hit.label));

test("a search finds one setting by its name, and by a word it never shows", () => {
  expect(named(searchSettings("time format", true))[0]).toBe("Time format");
  // A synonym, and a choice it offers.
  expect(named(searchSettings("chime", true))).toEqual(["Sound"]);
  expect(named(searchSettings("24-hour", true))).toEqual(["Time format"]);
  // The command key twice opens Matter's menu, which Shortcuts lists.
  expect(named(searchSettings("cmd cmd", true))[0]).toBe("Matter's menu");
  // An allowed action's line: what agents may then do.
  expect(named(searchSettings("flashes", true))).toEqual([settingOf("seeWindows").name]);
});

test("a name matched as typed comes before one found by its other words", () => {
  const hits = named(searchSettings("glass", true));
  expect(hits[0]).toBe("Glass");
  expect(hits).toContain("Glass controls");
});

test("a search finds Matter's pages and the quarks' by their names", () => {
  expect(searchSettings("permissions", true)).toContainEqual({
    kind: "page",
    page: "allowed",
    label: "Allowed actions",
  });
  // Not by "keyboard", a word Shortcuts is found by but doesn't show: in
  // words unseen, only a run that starts one counts.
  expect(searchSettings("board", true, [{ quark: "board", label: "Board" }])).toEqual([
    { kind: "quark", quark: "board", label: "Board" },
  ]);
});

test("nothing typed finds nothing, and letters picked from across a name are no match", () => {
  expect(searchSettings("  ", true)).toEqual([]);
  expect(named(searchSettings("font", true))[0]).toBe("Font");
  // t-e-r-m runs through "Time format" but is no word of it.
  expect(named(searchSettings("term", true))).not.toContain("Time format");
  // The first letters of its words are, in its name alone: not of words it
  // doesn't show, as "text field" might be.
  expect(named(searchSettings("tf", true))).toEqual(["Time format"]);
});

test("a setting is changed when its value differs from its default, whatever order its parts are in", () => {
  expect(changedSettings(AT_DEFAULTS)).toEqual([]);
  const { blur, brightness, saturation, density } = DEFAULT_APPEARANCE.glass;
  const reordered = { density, saturation, brightness, blur };
  expect(
    isChanged(settingOf("glass"), {
      ...AT_DEFAULTS,
      appearance: { ...DEFAULT_APPEARANCE, glass: reordered },
    }),
  ).toBe(false);
  const changed: SettingValues = {
    view: { timeFormat: "24h" },
    agents: {},
    appearance: { ...DEFAULT_APPEARANCE, density: "compact" },
    dictationKey: "right",
    seeWindows: false,
    changeLook: false,
  };
  expect(changedSettings(changed).map((setting) => setting.id)).toEqual([
    "timeFormat",
    "density",
    "dictationKey",
    "seeWindows",
    "changeLook",
  ]);
});

test("a setting with no default never reads as changed", () => {
  expect(isChanged(settingOf("personName"), AT_DEFAULTS)).toBe(false);
});

test("a setting whose value can't be read is neither changed nor at its default, and goes back with the rest", () => {
  const unread: SettingValues = {
    ...AT_DEFAULTS,
    view: undefined,
    agents: undefined,
    dictationKey: undefined,
    seeWindows: undefined,
    changeLook: undefined,
  };
  expect(changedSettings(unread)).toEqual([]);
  expect(unknownSettings(unread).map((setting) => setting.id)).toEqual([
    "notify",
    "timeFormat",
    "send",
    "toolCalls",
    "wrapCode",
    "idleCompaction",
    "autoCompactTargets",
    "resume",
    "quickAnswers",
    "fallback",
    "dictationKey",
    "seeWindows",
    "changeLook",
  ]);
  expect(withDefaults(unread, unknownSettings(unread))).toEqual(AT_DEFAULTS);
});

test("each half of the preferences is unread and put back on its own", () => {
  const viewUnread: SettingValues = { ...AT_DEFAULTS, view: undefined, agents: { resume: false } };
  expect(unknownSettings(viewUnread).map((setting) => setting.id)).toEqual([
    "notify",
    "timeFormat",
    "send",
    "toolCalls",
    "wrapCode",
  ]);
  expect(changedSettings(viewUnread).map((setting) => setting.id)).toEqual(["resume"]);
  const restored = withDefaults(viewUnread, unknownSettings(viewUnread));
  expect(restored.view).toEqual({});
  expect(restored.agents).toBe(viewUnread.agents);
});

test("putting defaults back resets only the settings named, in each store", () => {
  const changed: SettingValues = {
    view: { timeFormat: "24h", notify: "both" },
    agents: { resume: false },
    appearance: { ...DEFAULT_APPEARANCE, density: "compact", shape: "square" },
    dictationKey: "right",
    seeWindows: false,
    changeLook: false,
  };
  const one = withDefaults(changed, [settingOf("timeFormat"), settingOf("density")]);
  expect(one.view).toEqual({ notify: "both" });
  expect(one.agents).toEqual({ resume: false });
  expect(one.appearance).toEqual({ ...DEFAULT_APPEARANCE, shape: "square" });
  expect(one.dictationKey).toBe("right");
  expect(one.seeWindows).toBe(false);
  expect(one.changeLook).toBe(false);
  expect(withDefaults(changed, changedSettings(changed))).toEqual(AT_DEFAULTS);
});

test("Wrap code is searchable, resettable and included in Restore defaults", () => {
  expect(named(searchSettings("wrap code", true))).toContain("Wrap code");
  const values = { ...AT_DEFAULTS, view: { wrapCode: true } };
  expect(changedSettings(values).map((setting) => setting.name)).toEqual(["Wrap code"]);
  expect(withDefaults(values, changedSettings(values)).view).toEqual({});
});

test("where nothing hovers and the pointer is coarse, what is only about keys is found nowhere", () => {
  const keys = ["Shortcuts", "Matter's menu"];
  const commands = [
    { key: "open-settings", label: "Open Settings", owner: "Shortcuts", keys: "Ctrl+," },
  ];
  const found = (keyless: boolean) =>
    named(
      ["shortcut", "keyboard", "cmd cmd", "ctrl+,"].flatMap((query) =>
        searchSettings(query, true, [], commands, keyless),
      ),
    );
  expect(found(false)).toEqual(expect.arrayContaining([...keys, "Open Settings"]));
  expect(found(true).filter((name) => [...keys, "Open Settings"].includes(name))).toEqual([]);
});
