import { useMemo } from "react";
import { FONT_FAMILIES, type FontFamilyId, fontStack } from "../../../src/sdk/fonts.ts";
import { choose } from "../lib/choice.ts";
import { useChoice } from "../lib/use-choice.ts";

interface Font {
  id: string;
  name: string;
  group: string;
  text: string;
  display: string | undefined;
  code: string;
}

const stackOf = (name: string) => {
  const id = (Object.keys(FONT_FAMILIES) as FontFamilyId[]).find(
    (each) => FONT_FAMILIES[each].name === name,
  );
  return id ? fontStack(id) : undefined;
};

/** Every font, each drawn in its own faces; picking one sets the site's. */
export function FontCards({ fonts }: { fonts: Font[] }) {
  const chosen = useChoice().font;
  const noModes = useMemo(() => ({}), []);
  return (
    <ul className="font-cards">
      {fonts.map((font) => (
        <li key={font.id}>
          <button
            type="button"
            className="font-card"
            aria-pressed={font.id === chosen}
            onClick={() => choose({ font: font.id }, noModes)}
          >
            <span
              className="font-card-title"
              style={{ fontFamily: stackOf(font.display ?? font.text) }}
            >
              {font.name}
            </span>
            <span className="font-card-text" style={{ fontFamily: stackOf(font.text) }}>
              Quarks do the work; you shape them.
            </span>
            <span className="font-card-code" style={{ fontFamily: stackOf(font.code) }}>
              {font.code}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
