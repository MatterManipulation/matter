/** About twenty exchanges at first; another batch as the person reads up.
 * Off-screen rows skip layout and paint in conversation.css. */
export const ROWS_SHOWN = 40;

/** A held row stays first as the conversation grows. Losing it releases the
 * hold; Find adds its current match without changing the hold. */
export function rowRange(
  rows: readonly { key: string }[],
  first?: string,
): { from: number; first: string | undefined } {
  const held = first === undefined ? -1 : rows.findIndex((row) => row.key === first);
  return {
    from: held >= 0 ? held : Math.max(0, rows.length - ROWS_SHOWN),
    first: held < 0 ? undefined : first,
  };
}

export const earlierRow = (rows: readonly { key: string }[], from: number, count = ROWS_SHOWN) =>
  rows[Math.max(0, from - count)]?.key;
