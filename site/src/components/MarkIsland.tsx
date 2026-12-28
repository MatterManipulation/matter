import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { commandKey } from "../../../src/renderer/command-key.ts";
import { stageMark } from "../../../src/renderer/mark-place.ts";
import { Nucleus } from "../../../src/renderer/Nucleus.tsx";
import { FONTS, fontStack } from "../../../src/sdk/fonts.ts";
import type { SiteTheme } from "../lib/appearance.ts";
import { choose } from "../lib/choice.ts";
import { useChoice } from "../lib/use-choice.ts";

/** The menu's choices, opened with the focus on the theme in use, so the keyboard starts there. */
function Choices({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, []);
  return (
    <div ref={menu} className="nucleus-menu site-menu" role="menu" aria-label="Appearance">
      {children}
    </div>
  );
}

/** The site's mark hangs from the page's top centre, as the app's does on its stage. */
const SITE_MARK = stageMark();

/** The site's mark hears no voice. */
const silent = () => 0;

/** Matter's mark, hanging from the top of every page as it does from the
 * app's title row. Its menu paints the whole site in any of Matter's themes
 * and fonts. */
export function MarkIsland({ themes, fallback }: { themes: SiteTheme[]; fallback: string }) {
  const choice = useChoice({ built: false });
  const theme =
    themes.find((each) => each.id === choice.theme) ?? themes.find((each) => each.id === fallback);
  const command = useMemo(
    () => commandKey(/Mac/i.test(navigator.platform || navigator.userAgent) ? "darwin" : "linux"),
    [],
  );
  if (!theme) return null;
  return (
    <Nucleus
      fills={false}
      palette={theme.palette}
      label="Matter: the site's theme and font"
      working={false}
      waiting={false}
      notified={false}
      trouble={undefined}
      // The site's mark never dictates.
      dictation={undefined}
      voice={silent}
      place={SITE_MARK}
      command={command}
    >
      {() => (
        <Choices>
          <p className="site-menu-label" id="site-menu-themes">
            Theme
          </p>
          <fieldset className="site-menu-themes" aria-labelledby="site-menu-themes">
            {themes.map((each) => (
              <button
                key={each.id}
                type="button"
                role="menuitemradio"
                aria-checked={each.id === theme.id}
                className="nucleus-item site-menu-theme"
                onClick={() => choose({ theme: each.id, mode: each.palette.mode })}
              >
                <span
                  className="site-swatch"
                  style={{ background: each.palette.accent, borderColor: each.palette.background }}
                />
                {each.name}
              </button>
            ))}
          </fieldset>
          <p className="site-menu-label" id="site-menu-fonts">
            Font
          </p>
          <fieldset className="site-menu-fonts" aria-labelledby="site-menu-fonts">
            {FONTS.map((font) => (
              <button
                key={font.id}
                type="button"
                role="menuitemradio"
                aria-checked={font.id === choice.font}
                className="nucleus-item site-menu-font"
                style={{ fontFamily: fontStack("display" in font ? font.display : font.text) }}
                onClick={() => choose({ font: font.id })}
              >
                {font.name}
              </button>
            ))}
          </fieldset>
        </Choices>
      )}
    </Nucleus>
  );
}
