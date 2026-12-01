import * as Result from "effect/Result";
import type { GluonRef } from "../../sdk/gluons.ts";
import { decodeGluonRef } from "../../sdk/gluons-schema.ts";

/** A gluon on its way between lists, message boxes and owners' windows, in Matter's page. */
export const GLUON_DRAG = "application/x-matter-gluon";

/** Starts dragging `gluon`: other places in Matter take it whole, anywhere else its title. */
export function startGluonDrag(transfer: DataTransfer, gluon: GluonRef) {
  transfer.setData(GLUON_DRAG, JSON.stringify(gluon));
  transfer.setData("text/plain", gluon.title);
  transfer.effectAllowed = "copyMove";
}

/** The gluon a drop carries, or none: anything that isn't one is ignored. */
export function droppedGluon(transfer: DataTransfer): GluonRef | undefined {
  const raw = transfer.getData(GLUON_DRAG);
  if (!raw) return undefined;
  try {
    const parsed = decodeGluonRef(JSON.parse(raw));
    return Result.isSuccess(parsed) ? parsed.success : undefined;
  } catch {
    return undefined;
  }
}
