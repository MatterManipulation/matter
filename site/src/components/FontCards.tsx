import { codeFamily, FONT_FAMILIES, FONTS, fontStack } from "../../../src/sdk/fonts.ts";
import { choose } from "../lib/choice.ts";
import { useChoice } from "../lib/use-choice.ts";

/** Every font, each drawn in its own faces; picking one sets the site's. */
export function FontCards() {
  const chosen = useChoice().font;
  return (
    <ul className="font-cards">
      {FONTS.map((font) => (
        <li key={font.id}>
          <button
            type="button"
            className="font-card"
            aria-pressed={font.id === chosen}
            onClick={() => choose({ font: font.id })}
          >
            <span
              className="font-card-title"
              style={{ fontFamily: fontStack("display" in font ? font.display : font.text) }}
            >
              {font.name}
            </span>
            <span className="font-card-text" style={{ fontFamily: fontStack(font.text) }}>
              Quarks do the work; you shape them.
            </span>
            <span className="font-card-code" style={{ fontFamily: fontStack(codeFamily(font)) }}>
              {FONT_FAMILIES[codeFamily(font)].name}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
