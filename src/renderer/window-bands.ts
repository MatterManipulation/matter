/** What stacks in one window's band, from its glass up: its web pages, then
 * what the window draws over them (its dialogs and resize handles), then the
 * page one of those dialogs shows (a held item opened large). */
export const WINDOW_BAND = { base: 100, page: 1, over: 2, sheetPage: 3, size: 4 } as const;

/**
 * Each window with where it stacks: those on screen in the order they are
 * drawn, the one the person is in on top. A band holds a window whole, so a
 * window in front covers the pages of those behind it by stacking alone. A
 * window not on screen draws nothing and takes no band of its own, so the
 * bands stay under the workspace's dividers (380) for the first seventy
 * windows on screen at once.
 */
export function windowBands<Window extends { id: string; onScreen: boolean }>(
  windows: readonly Window[],
  active: string | null,
  /** The small window, which stacks over all the others. */
  top: string | null = null,
): (Window & { band: number })[] {
  const behind = windows.filter(({ id, onScreen }) => onScreen && id !== active && id !== top);
  const front = active !== null && active !== top ? 1 : 0;
  return windows.map((window) => {
    const at =
      window.id === top
        ? behind.length + front
        : window.id === active
          ? behind.length
          : Math.max(0, behind.indexOf(window));
    return { ...window, band: WINDOW_BAND.base + WINDOW_BAND.size * at };
  });
}
