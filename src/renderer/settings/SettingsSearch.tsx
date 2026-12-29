import { SearchField, useEscapeToClose } from "@matter/ui";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { useKeyless } from "../use-media.ts";
import {
  type CommandEntry,
  pageLabel,
  type QuarkPageEntry,
  type SettingsHit,
  searchSettings,
} from "./catalog.ts";

const hitKey = (hit: SettingsHit) =>
  hit.kind === "setting"
    ? `setting:${hit.setting.id}`
    : hit.kind === "page"
      ? `page:${hit.page}`
      : hit.kind === "command"
        ? `command:${hit.key}`
        : hit.kind === "row"
          ? `${hit.quark}:${hit.key}`
          : `quark:${hit.quark}`;

/**
 * The search at the top of Settings' sidebar: any one setting by its name,
 * help or other words, a page of Matter's or a quark's by its name. What it
 * found lists under the field, over the navigation, which stays where it
 * is. The arrow keys move through it and Enter picks, as a click does;
 * Escape empties the field, as every search field's does. A pick or the focus leaving the field puts the
 * list away, the words kept, as a phone's Back does: typing, an arrow key, a
 * press on the field or the focus coming back lists it again.
 */
export function SettingsSearch({
  quarks,
  onPick,
  onEscape,
  commands,
  onTheComputer,
}: {
  quarks: readonly QuarkPageEntry[];
  /** Drawn in a computer's own window (`useOnTheComputer`): what it finds there only is found. */
  onTheComputer: boolean;
  commands?: readonly CommandEntry[];
  onPick(hit: SettingsHit): void;
  /** An Escape in the field while it holds nothing, where that is the search's to hear. */
  onEscape?: (() => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [listed, setListed] = useState(false);
  const list = useId();
  const hits = searchSettings(query, onTheComputer, quarks, commands, useKeyless());
  const shown = Math.min(active, Math.max(0, hits.length - 1));
  const optionId = (index: number) => `${list}-${index}`;
  const field = useRef<HTMLInputElement>(null);
  const searching = listed && query.trim() !== "";
  // A phone's Back: its keyboard put away, the focus is still in the field.
  useEscapeToClose(
    () => setListed(false),
    searching,
    () => field.current?.closest("[data-window-id]") ?? null,
  );
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    // An input method's own: Enter accepts its word and the arrows move its list.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && onEscape) {
      event.preventDefault();
      onEscape();
      return;
    }
    if (!hits.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      // The first press on a list put away lists it again, where it was.
      if (!listed) return setListed(true);
      const step = event.key === "ArrowDown" ? 1 : hits.length - 1;
      const next = (shown + step) % hits.length;
      setActive(next);
      document.getElementById(optionId(next))?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter" && listed) {
      event.preventDefault();
      // As a click on it, so whatever a pick does (a drawer closing) happens alike.
      document.getElementById(optionId(shown))?.click();
    }
  };
  return (
    <div className="settings-search">
      <SearchField
        ref={field}
        variant="quiet"
        role="combobox"
        label="Search settings"
        // One word fits the sidebar at its narrowest, in any font and density.
        placeholder="Search"
        aria-expanded={searching && hits.length > 0}
        aria-controls={list}
        aria-autocomplete="list"
        aria-activedescendant={searching && hits.length ? optionId(shown) : undefined}
        value={query}
        onValue={(next) => {
          setQuery(next);
          setActive(0);
          setListed(true);
        }}
        // The focus stays in the field, which the list's options never take.
        onFocus={() => setListed(true)}
        onClick={() => setListed(true)}
        onBlur={() => setListed(false)}
        onKeyDown={keys}
      />
      {searching &&
        (hits.length ? (
          <div id={list} role="listbox" aria-label="Settings found" className="settings-hits">
            {hits.map((hit, index) => (
              <button
                key={hitKey(hit)}
                id={optionId(index)}
                type="button"
                role="option"
                aria-label={`${hit.kind === "setting" ? hit.setting.name : hit.label} ${hit.kind === "row" || hit.kind === "command" ? hit.owner : hit.kind === "setting" ? pageLabel(hit.setting.page) : hit.kind === "quark" ? "Quark" : "Page"}`}
                // The field keeps the focus: the arrows move through these, and a click picks one.
                tabIndex={-1}
                aria-selected={index === shown}
                className="settings-hit"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  // Picked, it is done with: the field empties for the next search.
                  setQuery("");
                  setActive(0);
                  setListed(false);
                  onPick(hit);
                }}
              >
                <span className="settings-hit-name">
                  {hit.kind === "setting" ? hit.setting.name : hit.label}
                </span>
                <span className="settings-hit-where">
                  {hit.kind === "setting"
                    ? pageLabel(hit.setting.page)
                    : hit.kind === "row" || hit.kind === "command"
                      ? hit.owner
                      : hit.kind === "quark"
                        ? "Quark"
                        : "Page"}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <p className="settings-hits settings-hits-none" role="status">
            No setting matches that.
          </p>
        ))}
    </div>
  );
}
