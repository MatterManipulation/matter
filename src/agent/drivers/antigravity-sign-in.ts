// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/provider/antigravityAuthSupport.ts
// `agy acp --login`'s link and the code pasted back, checked before either is
// used. Pure, so the renderer's engine table can hold them.

/** Where `agy acp --login` sends Google: its page shows the code to paste back. */
const CODE_PAGE = "https://antigravity.google/oauth-callback";
/** The longest link or pasted address taken. */
const LONGEST = 16_384;

const parsed = (text: string) =>
  text.length > LONGEST || /\s/.test(text) ? undefined : (URL.parse(text) ?? undefined);

const once = (url: URL, name: string) => url.searchParams.getAll(name).length === 1;

/** Whether `link` is Google's sign-in page for `agy`'s pasted-code sign-in:
 * Google's own address, asking for a code, with one state, whose page after
 * is Antigravity's own. */
export function agyLoginLink(link: string): boolean {
  const url = parsed(link);
  const state = url?.searchParams.get("state");
  return (
    url !== undefined &&
    url.origin === "https://accounts.google.com" &&
    url.pathname === "/o/oauth2/auth" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    once(url, "state") &&
    once(url, "redirect_uri") &&
    once(url, "response_type") &&
    url.searchParams.get("response_type") === "code" &&
    url.searchParams.get("redirect_uri") === CODE_PAGE &&
    state !== null &&
    state !== undefined &&
    state.length > 0 &&
    state.length <= 512
  );
}

/** What `agy` is typed for `pasted`, after it showed `link`: the code
 * Antigravity's page shows, or that page's whole address when it answers
 * this sign-in (its state). None for anything else, a line break included. */
export function agyLoginCode(pasted: string, link: string): string | undefined {
  const value = pasted.trim();
  if (/^[\w./~-]{1,2048}$/.test(value)) return value;
  const url = parsed(value);
  const state = parsed(link)?.searchParams.get("state");
  if (
    url === undefined ||
    !state ||
    `${url.origin}${url.pathname}` !== CODE_PAGE ||
    url.username !== "" ||
    url.password !== "" ||
    !once(url, "state") ||
    url.searchParams.get("state") !== state ||
    !once(url, "code") ||
    !url.searchParams.get("code")
  )
    return undefined;
  return value;
}
