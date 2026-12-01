import { useMemo } from "react";
import type { ThemePalette } from "../../../src/sdk/appearance.ts";
import { choose } from "../lib/choice.ts";
import { useChoice } from "../lib/use-choice.ts";

/** The colours a card shows of its theme, after its background and text. */
const INKS = ["accent", "red", "yellow", "green", "cyan", "blue", "magenta"] as const;

interface Theme {
  id: string;
  name: string;
  palette: ThemePalette;
}

/** Every theme as a small window in its own colours; picking one paints the site. */
export function ThemeCards({ themes }: { themes: Theme[] }) {
  const chosen = useChoice().theme;
  const modes = useMemo(
    () => Object.fromEntries(themes.map((theme) => [theme.id, theme.palette.mode])),
    [themes],
  );
  return (
    <ul className="theme-cards">
      {themes.map(({ id, name, palette }) => (
        <li key={id}>
          <button
            type="button"
            className="theme-card"
            aria-pressed={id === chosen}
            onClick={() => choose({ theme: id }, modes)}
            style={{
              background: palette.background,
              color: palette.foreground,
              borderColor: id === chosen ? palette.accent : undefined,
            }}
          >
            <span className="theme-card-name" style={{ color: palette.bright_foreground }}>
              {name}
            </span>
            <span className="theme-card-mode">{palette.mode === "dark" ? "Dark" : "Light"}</span>
            <span className="theme-card-inks" aria-hidden="true">
              {INKS.map((ink) => (
                <span key={ink} style={{ background: palette[ink] }} />
              ))}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
