import { useEffect, useState } from "react";
import { matchesAll, searchWords } from "../../../src/renderer/search.ts";
import { platformsLabel } from "../../../src/sdk/quark-platforms.ts";
import { QuarkIcon } from "../../../src/ui/QuarkIcon.tsx";
import {
  installRequest,
  LISTING_PATH,
  type Shelf,
  type ShelfQuark,
  shelfOf,
} from "../../marketplace.ts";

/** Lists this long need search; the marketplace owns this display threshold. */
const SEARCHED_FROM = 7;

type QuarksState = { state: "loading" } | { state: "loaded"; shelf: Shelf };

/** The official marketplace's quarks, from the listing Matter reads. */
function useQuarks(): QuarksState {
  const [state, setState] = useState<QuarksState>({ state: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    void fetch(LISTING_PATH, { signal: controller.signal })
      .then(
        async (response): Promise<Shelf> =>
          response.ok ? shelfOf(await response.json()) : { ok: false },
      )
      .catch((): Shelf => ({ ok: false }))
      .then((shelf) => {
        if (!controller.signal.aborted) setState({ state: "loaded", shelf });
      });
    return () => controller.abort();
  }, []);
  return state;
}

function Quark({ quark }: { quark: ShelfQuark }) {
  const [copy, setCopy] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  const only = platformsLabel(quark.platforms);
  const copyRequest = async () => {
    setCopy("copying");
    try {
      await navigator.clipboard.writeText(installRequest(quark));
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };
  return (
    <li className="marketplace-tile quark">
      <div className="marketplace-tile-open">
        {quark.icon ? (
          <span className="marketplace-glyph">
            <QuarkIcon url={quark.icon} />
          </span>
        ) : (
          <span
            className="marketplace-glyph"
            data-initial={quark.title.charAt(0).toUpperCase()}
            aria-hidden="true"
          />
        )}
        <h3 className="marketplace-tile-title">{quark.title}</h3>
        {only && <span className="quark-platforms">{only}</span>}
        <p className="marketplace-tile-summary">{quark.summary}</p>
      </div>
      <div className="marketplace-actions">
        <button
          type="button"
          className="matter-button"
          disabled={copy === "copying"}
          onClick={() => void copyRequest()}
          aria-live="polite"
        >
          {copy === "copying" ? "Copying…" : copy === "copied" ? "Copied" : "Copy for your agent"}
        </button>
        {copy === "copied" && (
          <span className="quark-hint">Paste it into Matter's conversation.</span>
        )}
        {copy === "failed" && (
          <span className="quark-hint" role="alert">
            Copy failed. Allow clipboard access, then try again.
          </span>
        )}
      </div>
    </li>
  );
}

/** The official quarks, live: on the landing as they come, on the Quarks page
 * with search once there are enough to need it. */
export function QuarkShelf({ searchable = false }: { searchable?: boolean }) {
  const state = useQuarks();
  const [query, setQuery] = useState("");
  if (state.state === "loading")
    return (
      <p className="quarks-note" role="status">
        Reading the marketplace…
      </p>
    );
  const { shelf } = state;
  if (!shelf.ok)
    return (
      <p className="quarks-note" data-problem="" role="alert">
        Quarks are unavailable. Reload the page later to try again.
      </p>
    );
  if (!shelf.quarks.length) return <p className="quarks-note">No quarks are listed yet.</p>;
  const words = searchWords(query);
  const quarks = shelf.quarks.filter((quark) => matchesAll(words, quark.title, quark.summary));
  return (
    <div className="quarks">
      {searchable && shelf.quarks.length >= SEARCHED_FROM && (
        <input
          type="search"
          className="quarks-search"
          aria-label="Search quarks"
          placeholder="Search quarks"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {quarks.length ? (
        <ul className="marketplace-shelf quarks-list">
          {quarks.map((quark) => (
            <Quark key={quark.url} quark={quark} />
          ))}
        </ul>
      ) : (
        <p className="quarks-note" role="status">
          No quarks match.
        </p>
      )}
    </div>
  );
}
