/** An opened page's zoom: from half its size to twice it, a quarter at a step. */
export const PAGE_ZOOM = { least: 0.5, most: 2, step: 0.25 } as const;

/** `zoom` a step in or out (`by` 1 or -1), held within `PAGE_ZOOM`. */
export const zoomStep = (zoom: number, by: 1 | -1) =>
  Math.min(PAGE_ZOOM.most, Math.max(PAGE_ZOOM.least, zoom + by * PAGE_ZOOM.step));
