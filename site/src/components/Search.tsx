import { type KeyboardEvent, useEffect, useRef, useState } from "react";

/** What Pagefind answers for a page, the parts the panel shows. */
interface Found {
  url: string;
  title: string;
  excerpt: string;
}
interface Pagefind {
  search(query: string): Promise<{ results: { data(): Promise<PagefindData> }[] }>;
}
interface PagefindData {
  url: string;
  excerpt: string;
  meta: { title?: string };
}

const SHOWN = 8;
/** Built by `pnpm site:build` from the docs pages; served next to them. */
const INDEX = "/pagefind/pagefind.js";

let loading: Promise<Pagefind> | undefined;
function pagefind(): Promise<Pagefind> {
  loading ??= import(/* @vite-ignore */ INDEX).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

type State =
  | { state: "idle" }
  | { state: "searching" }
  | { state: "found"; results: Found[] }
  | { state: "unavailable" };

/** Search over the docs: a field in the title row opens a panel of results
 * the keyboard moves through. */
export function Search() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<State>({ state: "idle" });
  const [active, setActive] = useState(0);

  useEffect(() => {
    const words = query.trim();
    if (!words) {
      setFound({ state: "idle" });
      return;
    }
    let current = true;
    setFound({ state: "searching" });
    pagefind()
      .then((index) => index.search(words))
      .then(({ results }) => Promise.all(results.slice(0, SHOWN).map((result) => result.data())))
      .then((pages) => {
        if (!current) return;
        setActive(0);
        setFound({
          state: "found",
          results: pages.map((page) => ({
            url: page.url.replace(/\/index\.html$/, "").replace(/\.html$/, ""),
            title: page.meta.title ?? page.url,
            excerpt: page.excerpt,
          })),
        });
      })
      .catch(() => current && setFound({ state: "unavailable" }));
    return () => {
      current = false;
    };
  }, [query]);

  // The result the keyboard chose stays in sight in the panel.
  useEffect(() => {
    if (found.state !== "found") return;
    document.getElementById(`site-search-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active, found]);

  const open = () => {
    dialog.current?.showModal();
    input.current?.select();
    void pagefind().catch(() => undefined);
  };
  const results = found.state === "found" ? found.results : [];
  const move = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((at) => (results.length ? (at + step + results.length) % results.length : 0));
    } else if (event.key === "Enter" && results[active]) {
      event.preventDefault();
      window.location.assign(results[active].url);
    }
  };

  return (
    <>
      <button type="button" className="site-search-open" aria-label="Search docs" onClick={open}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" />
          <path d="m10.5 10.5 3 3" />
        </svg>
        <span aria-hidden="true">Search docs</span>
      </button>
      <dialog
        ref={dialog}
        className="site-search matter-glass"
        aria-label="Search the docs"
        // The page around the panel puts it away; Escape does too, as for any dialog.
        onPointerDown={(event) => event.target === dialog.current && dialog.current.close()}
      >
        <div className="site-search-field">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input
            ref={input}
            type="search"
            aria-label="Search the docs"
            placeholder="Search the docs"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={move}
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls="site-search-results"
            aria-activedescendant={results[active] ? `site-search-${active}` : undefined}
          />
        </div>
        {found.state === "searching" && (
          <p className="site-search-note" role="status">
            Searching…
          </p>
        )}
        {found.state === "unavailable" && (
          <p className="site-search-note" role="alert">
            Search is unavailable. Reload the page to try again.
          </p>
        )}
        {found.state === "found" && results.length === 0 && (
          <p className="site-search-note" role="status">
            No pages match.
          </p>
        )}
        {results.length > 0 && (
          <div className="site-search-results" id="site-search-results" role="listbox">
            {results.map((result, index) => (
              <div
                key={result.url}
                id={`site-search-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
              >
                <a href={result.url} onMouseEnter={() => setActive(index)}>
                  <span className="site-search-title">{result.title}</span>
                  {/* Pagefind's excerpt: the page's own text, the matches in <mark>. */}
                  <span
                    className="site-search-excerpt"
                    // biome-ignore lint/security/noDangerouslySetInnerHtml: Pagefind escapes the page text and adds only <mark>.
                    dangerouslySetInnerHTML={{ __html: result.excerpt }}
                  />
                </a>
              </div>
            ))}
          </div>
        )}
      </dialog>
    </>
  );
}
