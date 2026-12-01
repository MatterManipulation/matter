/** What a version is, as a manifest writes it: a whole number from 1, of up
 * to six digits. */
export const INTERFACE_VERSION = /^[1-9][0-9]{0,5}$/;

/** The field of a built contract package's `package.json` naming the quark
 * that provides it: the build writes it from that quark's `quark.json`, and a
 * consumer's build reads it to know whose interfaces it uses. */
export const CONTRACT_OWNER = "matterQuark";
