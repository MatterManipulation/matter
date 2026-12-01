import * as Schema from "effect/Schema";
import { oneLine } from "./one-line.ts";
import { QUARK_TITLE_MAX, quarkIdProblem } from "./quark-id-rules.ts";

export { QUARK_ID_RULE } from "./quark-id-rules.ts";

export const quarkIdSchema = Schema.String.check(
  Schema.makeFilter((value) => quarkIdProblem(value)),
);

/** One install of a quark: a reinstall is another, so what named the old one
 * goes stale instead of reaching the new one. */
export const installationSchema = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
);

/** A quark's title, in its manifest and wherever it is shown: one line, as a
 * row draws it and agents read it in Matter's lines. */
export const quarkTitleSchema = oneLine(QUARK_TITLE_MAX);
