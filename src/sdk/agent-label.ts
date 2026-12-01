/** A quark agent's place as Matter names it: none where it only repeats its
 * quark's title, which the line says already. */
export const namedPlace = (title: string, place?: string): string | undefined =>
  place === title ? undefined : place;

/** A quark agent's owner on the cards from the mark. Its place names the
 * conversation as the person knows it; the quark alone owns an unnamed one. */
export function quarkAgentLine(title: string, place?: string) {
  const named = namedPlace(title, place);
  return named ? ([title, named] as const) : ([title] as const);
}
