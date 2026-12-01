import { defineCommands, defineService, defineSettings, Setting } from "@matter/sdk";
import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";

/** A place a command opens; the probe draws no window, so nothing opens it. */
const views = defineViews({ main: { title: "Main", params: Schema.Struct({}) } });
export const settings = defineSettings({
  instructions: Setting.text({
    title: "My instructions",
    help: "",
    default: "",
    multiline: true,
    maxLength: 240,
  }),
  compact: Setting.toggle({ title: "Compact", help: "Compact rows", default: false }),
  color: Setting.select({
    title: "Color",
    help: "Row color",
    default: "blue",
    options: [
      { value: "blue", label: "Blue" },
      { value: "red", label: "Red" },
    ],
  }),
});
/** A setting no row lists, made only when it is read: the build, which
 * refuses one its backend declares unlisted, never sees it. */
export const unlisted = () =>
  defineSettings({
    absent: Setting.toggle({ title: "Absent", help: "Unlisted", default: false }),
  });
export const Probe = defineService("probe", {
  get: { output: Schema.Boolean },
  missing: {},
});
export const commands = defineCommands({
  check: { title: "Check", keys: ["Mod+K"], run: Probe.missing },
  focus: { title: "Focus", keys: ["Mod+F"] },
  open: { title: "Open", keys: [], open: { view: views.main } },
});
