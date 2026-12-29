import { ListState, SearchField, WindowDock } from "@matter/ui";
import { HandRow } from "@matter/ui/host";
import { useId, useState } from "react";
import { useKeyless } from "../use-media.ts";
import {
  type CommandEntry,
  HAND_GROUPS,
  pageLabel,
  pageShown,
  type QuarkPageEntry,
  type SettingsHit,
  type SettingsPage,
  searchSettings,
} from "./catalog.ts";
import { PAGE_ICONS } from "./page-icons.tsx";
import { usePageValues } from "./page-values.ts";
import { hitKey, hitName, hitPage } from "./SettingsSearch.tsx";

/** Settings' list in the hand, the page it opens on: each page a row with its
 * value now, in groups, and the bar's search, whose results take the list's
 * place, each saying the page it is on. */
export function SettingsList({
  quarks,
  commands,
  onTheComputer,
  onPage,
  onPick,
}: {
  quarks: readonly QuarkPageEntry[];
  commands: readonly CommandEntry[];
  onTheComputer: boolean;
  onPage(page: SettingsPage): void;
  onPick(hit: SettingsHit): void;
}) {
  const [query, setQuery] = useState("");
  const keyless = useKeyless();
  const searching = query.trim() !== "";
  const hits = searchSettings(query, onTheComputer, quarks, commands, keyless);
  const pick = (hit: SettingsHit) => {
    // Picked, it is done with: coming back finds the list.
    setQuery("");
    onPick(hit);
  };
  return (
    <>
      {!searching ? (
        <Pages onTheComputer={onTheComputer} onPage={onPage} />
      ) : hits.length > 0 ? (
        <ul className="settings-list matter-hand-rows" aria-label="Settings found">
          {hits.map((hit) => (
            <li key={hitKey(hit)}>
              <HandRow name={hitName(hit)} value={hitPage(hit)} goes onClick={() => pick(hit)} />
            </li>
          ))}
        </ul>
      ) : (
        <ListState role="status">No setting matches that.</ListState>
      )}
      <WindowDock label="Search settings">
        <SearchField
          label="Search settings"
          value={query}
          onValue={setQuery}
          enterKeyHint="search"
          onKeyDown={(event) => {
            const [first] = hits;
            if (event.key !== "Enter" || event.nativeEvent.isComposing || !first) return;
            event.preventDefault();
            pick(first);
          }}
        />
      </WindowDock>
    </>
  );
}

function Pages({
  onTheComputer,
  onPage,
}: {
  onTheComputer: boolean;
  onPage(page: SettingsPage): void;
}) {
  const values = usePageValues();
  const id = useId();
  return (
    <nav className="settings-list" aria-label="Settings sections">
      {HAND_GROUPS.map(({ title, pages }) => (
        <section
          key={pages[0]}
          className="matter-hand-rows"
          aria-labelledby={title && `${id}-${title}`}
        >
          {title && (
            <h3 id={`${id}-${title}`} className="matter-hand-rows-title">
              {title}
            </h3>
          )}
          {pages
            .filter((page) => pageShown(page, onTheComputer))
            .map((page) => (
              <HandRow
                key={page}
                icon={PAGE_ICONS[page]}
                name={pageLabel(page)}
                value={values[page]?.value}
                needs={values[page]?.needs}
                goes
                onClick={() => onPage(page)}
              />
            ))}
        </section>
      ))}
    </nav>
  );
}
