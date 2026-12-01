/** An arrow key, as a menu of rows reads it. */
type Arrow = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

export const isArrow = (key: string): key is Arrow =>
  key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";

/**
 * Where an arrow moves in a menu laid out in rows, each row its items left to
 * right: left and right along the row, stopping at its ends; up and down to
 * the row before or after, wrapping round, landing on that row's chosen item
 * when it has one (the arrangement that is on), otherwise at the same place,
 * or its last item when it is shorter.
 */
export function menuStep(
  rows: readonly number[],
  at: { row: number; col: number },
  arrow: Arrow,
  chosen: (row: number) => number | undefined,
): { row: number; col: number } {
  if (arrow === "ArrowLeft") return { row: at.row, col: Math.max(0, at.col - 1) };
  if (arrow === "ArrowRight")
    return { row: at.row, col: Math.min((rows[at.row] ?? 1) - 1, at.col + 1) };
  const row = (at.row + (arrow === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
  return { row, col: chosen(row) ?? Math.min(at.col, (rows[row] ?? 1) - 1) };
}
