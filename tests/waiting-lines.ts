/** Matter's waiting lines in `scope` (`WaitingLine`, `ListState tone="loading"`),
 * each with its words and whether the person sees it now: through the timing
 * rule's delay a line keeps its room, unseen (`data-waiting`), and its words
 * are in the page all the same, so a test of a wait asks this. */
export const waitingLines = (scope: ParentNode) =>
  [...scope.querySelectorAll<HTMLElement>('[data-tone="loading"]')].map((line) => ({
    text: line.textContent ?? "",
    shown: !line.hasAttribute("data-waiting"),
  }));
