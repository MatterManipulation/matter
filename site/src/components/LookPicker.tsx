import { useMemo } from "react";
import type { ThemePalette } from "../../../src/sdk/appearance.ts";
import { FONT_FAMILIES, type FontFamilyId, fontStack } from "../../../src/sdk/fonts.ts";
import { choose } from "../lib/choice.ts";
import { useChoice } from "../lib/use-choice.ts";

interface Theme {
  id: string;
  name: string;
  palette: ThemePalette;
}
interface Font {
  id: string;
  name: string;
  text: string;
  display: string | undefined;
}

const stackOf = (name: string) => {
  const id = (Object.keys(FONT_FAMILIES) as FontFamilyId[]).find(
    (each) => FONT_FAMILIES[each].name === name,
  );
  return id ? fontStack(id) : undefined;
};

/** Every theme and font in one window, as Matter's Appearance lists them: a
 * pick paints the whole page at once. */
export function LookPicker({ themes, fonts }: { themes: Theme[]; fonts: Font[] }) {
  const chosen = useChoice();
  const modes = useMemo(
    () => Object.fromEntries(themes.map((theme) => [theme.id, theme.palette.mode])),
    [themes],
  );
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
                onClick={() => choose({ theme: id }, modes)}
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
            {fonts.map((font) => (
              <button
                key={font.id}
                type="button"
                className="look-chip"
                aria-pressed={font.id === chosen.font}
                style={{ fontFamily: stackOf(font.display ?? font.text) }}
                onClick={() => choose({ font: font.id }, modes)}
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
