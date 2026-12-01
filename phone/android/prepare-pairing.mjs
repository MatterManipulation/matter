import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { preparePairing } from "../pairing/prepare-pairing.mjs";

const [, , assets, resources] = process.argv;
const drawable = join(resources, "drawable-nodpi");
mkdirSync(drawable, { recursive: true });
copyFileSync(
  new URL("../../src/renderer/assets/logo.png", import.meta.url),
  join(drawable, "matter_mark.png"),
);
for (const palette of preparePairing(assets)) {
  const night = palette.mode === "dark";
  const folder = join(resources, night ? "values-night" : "values");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "pairing.xml"),
    `<resources>
    <color name="matter_window">${palette.background}</color>
    <bool name="matter_light_bars">${!night}</bool>
    <style name="MatterTheme" parent="@android:style/Theme.Material.${night ? "" : "Light."}NoActionBar">
        <item name="android:windowBackground">@color/matter_window</item>
        <item name="android:windowSplashScreenBackground">@color/matter_window</item>
        <item name="android:windowSplashScreenAnimatedIcon">@drawable/matter_mark</item>
        <item name="android:windowLightStatusBar">@bool/matter_light_bars</item>
        <item name="android:windowLightNavigationBar">@bool/matter_light_bars</item>
        <item name="android:windowActionModeOverlay">true</item>
    </style>
</resources>
`,
  );
}
