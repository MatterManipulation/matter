import type { Person } from "./person-schema.ts";

/** The longest name and the longest "what I do" the person can give. */
export const PERSON_LIMITS = { name: 80, work: 200 } as const;

export type { Person } from "./person-schema.ts";

/** A home where nothing has been said. */
export const NOBODY: Person = {};

/** What every agent in Matter is told about the person, in the host's voice;
 * undefined when nothing has been said, so nothing is told. */
export function personLine({ name, work, codes }: Person): string | undefined {
  const who = [name, work].filter(Boolean).join(", ");
  const code =
    codes === undefined
      ? undefined
      : codes
        ? "writes code"
        : "doesn't write code, so keep code and technical steps out of sight unless asked";
  const said = [who, code].filter(Boolean).join("; ");
  return said ? `The person: ${said}.` : undefined;
}
