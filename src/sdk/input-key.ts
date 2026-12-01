/** An input's key: its JSON with every object's keys in one order, so
 * `{ a, b }` and `{ b, a }` are one read, and one follow. None for no input. */
export function inputKey(input: unknown): string {
  return input === undefined ? "" : JSON.stringify(sorted(input));
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
        )
      : value;
