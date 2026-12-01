// The one standard function the page and every quark's bundle call that a web
// view at Matter's floor (`floor.ts`: Chrome 118, Safari 17.4) may lack:
// `URL.canParse`, native from Chrome 120, which Effect's `Schema.URL` and
// Matter's own schemas call. It is given where missing, exactly as the
// standard says, before any other module of the page or a quark runs
// (`main.tsx` imports this first). Nothing else is filled in: what else the
// page calls is at the floor or checked for where it is called. This file
// imports nothing.

/** `URL.canParse(url, base)` (URL): whether `new URL(url, base)` would parse. */
export function urlCanParse(
  url: string | URL,
  base: string | URL | undefined = undefined,
): boolean {
  try {
    new URL(url, base);
    return true;
  } catch {
    return false;
  }
}

// As a built-in has it: writable, configurable, not enumerable.
if (!("canParse" in URL))
  Object.defineProperty(URL, "canParse", {
    value: urlCanParse,
    writable: true,
    configurable: true,
    enumerable: false,
  });
