import { RESERVED_QUARK_IDS } from "./matter-names.ts";

/** What a quark's ID may be, said once, for errors and the guide. */
export const QUARK_ID_RULE =
  "lowercase letters, digits and single hyphens, starting with a letter, ending with a letter or digit, at most 64 characters";
/** One title fits the rows that draw it. */
export const QUARK_TITLE_MAX = 256;
const QUARK_ID_PATTERN = /^(?=.{1,64}$)[a-z](?:-?[a-z0-9])*$/;
export const quarkIdProblem = (value: string): string | undefined => {
  if (!QUARK_ID_PATTERN.test(value)) return `A quark ID is ${QUARK_ID_RULE}`;
  if (RESERVED_QUARK_IDS.includes(value))
    return `${JSON.stringify(value)} is Matter's own; choose another ID`;
  if (Object.hasOwn(Object.prototype, value))
    return `${JSON.stringify(value)} is a reserved name; choose another ID`;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(value))
    return `${JSON.stringify(value)} names a device on Windows; choose another ID`;
  return undefined;
};
