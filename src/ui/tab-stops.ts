/** What Tab may land on. */
const TABBABLE = `a[href], iframe, [contenteditable='true'], [tabindex]:not([tabindex='-1']),
  button:not([disabled]), select:not([disabled]), textarea:not([disabled]),
  input:not([disabled]):not([type='hidden'])`;

/** The stops Tab may land on under `root`, in the order of the document. */
export function tabStops(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) =>
      element.tabIndex > -1 &&
      element.closest("[hidden]") === null &&
      element.getAttribute("aria-hidden") !== "true" &&
      element.closest("[inert]") === null,
  );
}
