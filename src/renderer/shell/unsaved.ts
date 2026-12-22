import * as Atom from "effect/reactivity/Atom";

/** What would take Settings from an open file: another computer, another
 * page, and its window's close, in the order they then happen. */
const PARTS = ["computer", "page", "window"] as const;
type Part = (typeof PARTS)[number];
type Leave = (ctx: Atom.WriteContext<unknown>) => void;

/** While an open page holds what the person hasn't saved, Settings stays as
 * it is: the last they asked of each part waits until that is settled. */
const heldAtom = Atom.keepAlive(
  Atom.make<{ readonly held: boolean; readonly waiting: { readonly [P in Part]?: Leave } }>({
    held: false,
    waiting: {},
  }),
);

/** Whether an open page holds Settings where it is, written by that page;
 * read, whether the person is waiting to leave it. */
export const settingsHeldAtom = Atom.writable(
  (get) => PARTS.some((part) => get(heldAtom).waiting[part] !== undefined),
  (ctx, held: boolean) => {
    const { waiting } = ctx.get(heldAtom);
    ctx.set(heldAtom, { held, waiting: held ? waiting : {} });
    if (!held) for (const part of PARTS) waiting[part]?.(ctx);
  },
);

/** Written to leave what Settings shows: `leave` happens now, or once the
 * open page is settled. With no `leave`, what that part waited for is off. */
export const leaveSettingsAtom = Atom.writable(
  () => undefined,
  (ctx, { part, leave }: { readonly part: Part; readonly leave: Leave | undefined }) => {
    const { held, waiting } = ctx.get(heldAtom);
    if (held) ctx.set(heldAtom, { held, waiting: { ...waiting, [part]: leave } });
    else leave?.(ctx);
  },
);
