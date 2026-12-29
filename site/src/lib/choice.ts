// The visitor's theme and font, kept in their own browser only. The page's
// first script (Frame.astro) restores them before the first paint; the islands
// read them from the document and hear each change.

const KEYS = { theme: "matter-site-theme", font: "matter-site-font" } as const;
const CHANGE = "matter-site:choice";

export type Choice = { theme: string; font: string };

export function currentChoice(): Choice {
  const root = document.documentElement;
  return { theme: root.dataset.theme ?? "", font: root.dataset.font ?? "" };
}

/** Paints the whole page in `next` and keeps it for the visitor's next visit. */
export function choose(
  next: { theme: string; mode: "dark" | "light"; font?: never } | { font: string; theme?: never },
) {
  const root = document.documentElement;
  if (next.theme) {
    root.dataset.theme = next.theme;
    root.dataset.mode = next.mode;
  }
  if (next.font) root.dataset.font = next.font;
  for (const key of ["theme", "font"] as const) {
    const value = next[key];
    if (!value) continue;
    try {
      localStorage.setItem(KEYS[key], value);
    } catch {
      // a browser that keeps nothing paints the site's default next time
    }
  }
  window.dispatchEvent(new Event(CHANGE));
}

export function onChoice(listener: () => void): () => void {
  window.addEventListener(CHANGE, listener);
  return () => window.removeEventListener(CHANGE, listener);
}

/** The same restore, as the inline script in every page's head runs it. */
export function restoreScript(themes: Record<string, string>, fonts: readonly string[]): string {
  return `(()=>{const r=document.documentElement,t=${JSON.stringify(themes)},f=${JSON.stringify(fonts)};let a,b;try{a=localStorage.getItem(${JSON.stringify(KEYS.theme)});b=localStorage.getItem(${JSON.stringify(KEYS.font)})}catch{}if(a&&t[a]){r.dataset.theme=a;r.dataset.mode=t[a]}if(b&&f.includes(b))r.dataset.font=b})()`;
}
