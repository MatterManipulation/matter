import { useEffect, useLayoutEffect, useRef, useState } from "react";

type Katex = typeof import("katex")["default"];

let katex: Katex | undefined;
let loading: Promise<Katex> | undefined;

/** KaTeX and its stylesheet, fetched the first time an answer shows a
 * formula. Matter's build puts the stylesheet beside the page's assets, its
 * fonts beside it (scripts/build-steps.mjs). */
function loadKatex(): Promise<Katex> {
  loading ??= (async () => {
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = new URL("./assets/katex/katex.min.css", document.baseURI).href;
    document.head.append(sheet);
    katex = (await import("katex")).default;
    return katex;
  })();
  return loading;
}

/** A formula typeset, inline or on a line of its own; its TeX while KaTeX
 * loads. A formula KaTeX can't read shows its TeX in the problem tone. */
export function Formula({ tex, display }: { tex: string; display: boolean }) {
  const [ready, setReady] = useState(katex);
  const typeset = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (ready) return;
    let current = true;
    loadKatex().then(
      (loaded) => current && setReady(loaded),
      // Without KaTeX the formula stays its TeX.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [ready]);
  // KaTeX writes its own markup into the element, which React leaves empty.
  useLayoutEffect(() => {
    if (!ready || !typeset.current) return;
    // `\[` on a line of its own leaves the line breaks around the formula in it.
    ready.render(tex.trim(), typeset.current, {
      displayMode: display,
      output: "htmlAndMathml",
      throwOnError: false,
      errorColor: "var(--matter-danger)",
      maxSize: 50,
    });
  }, [ready, tex, display]);
  const shape = display ? "" : undefined;
  if (!ready)
    return (
      <code className="conversation-formula-tex" data-display={shape}>
        {tex}
      </code>
    );
  return <span ref={typeset} className="conversation-formula" data-display={shape} />;
}
