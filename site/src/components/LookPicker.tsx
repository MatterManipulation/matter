import { FONTS, fontStack } from "../../../src/sdk/fonts.ts";
import type { SiteTheme } from "../lib/appearance.ts";
import { choose } from "../lib/choice.ts";
import { useChoice } from "../lib/use-choice.ts";

/** Every theme and font in one window, as Matter's Appearance lists them: a
 * pick paints the whole page at once. */
export function LookPicker({ themes }: { themes: SiteTheme[] }) {
  const chosen = useChoice();
  return (
    <section className="site-window look" aria-label="Appearance">
      <header className="site-window-head">Appearance</header>
      <div className="look-body">
        <fieldset className="look-group">
          <legend>Theme</legend>
          <div className="look-chips">
            {themes.map(({ id, name, palette }) => (
              <button
                key={id}
                type="button"
                className="look-chip"
                aria-pressed={id === chosen.theme}
                onClick={() => choose({ theme: id, mode: palette.mode })}
              >
                <span
                  className="look-swatch"
                  style={{ background: palette.background, borderColor: palette.accent }}
                />
                {name}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="look-group">
          <legend>Font</legend>
          <div className="look-chips">
            {FONTS.map((font) => (
              <button
                key={font.id}
                type="button"
                className="look-chip"
                aria-pressed={font.id === chosen.font}
                style={{ fontFamily: fontStack("display" in font ? font.display : font.text) }}
                onClick={() => choose({ font: font.id })}
              >
                {font.name}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
    </section>
  );
}
