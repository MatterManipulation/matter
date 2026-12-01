import { Icon, type IconName, QUARKS_PATH } from "../ui/icons.tsx";

/** Matter's glyph for quarks as a picture, for a quark whose own icon can't
 * be read (off, failed or gone): drawn as a mask, as a quark's icon is. */
export const QUARKS_GLYPH_URL = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${QUARKS_PATH}"/></svg>`,
)}`;

/** A glyph for one of Matter's windows or what the palette opens, sized by
 * where it shows (`.matter-nav-icon`). */
export function NavIcon({ name }: { name: IconName }) {
  return <Icon name={name} className="matter-nav-icon" />;
}
