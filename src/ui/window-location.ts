// A place in a quark's window: a type of the kit's, kept apart from the
// window's route (`location.tsx`), which is Matter's page's.

/** Where a window is: a view of its quark and that view's params. */
export interface WindowLocation {
  view: string;
  params: unknown;
}
