import * as Context from "effect/Context";
import type { DeskService } from "../contract/desk.ts";
import type { DeskGone } from "../door/desk.ts";

/**
 * The system's choosers, over Matter's window, which the desk picks: what the
 * person chose, or none when they cancelled or no window is there to hold
 * one; `ChooserUnavailable` when the system's can't open.
 */
export class ChooserDesk extends Context.Service<ChooserDesk, DeskService<"chooser", DeskGone>>()(
  "@matter/ChooserDesk",
) {}
