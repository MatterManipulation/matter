import type { QuarkBuilding } from "../sdk/desktop.ts";

/** What builds quarks waits on while Matter's kit is prepared, a minute or
 * more on a first start under a virus scanner. */
export const TOOLS_WORDS = "Matter is getting its tools ready";
export const STEP_WORDS: Record<QuarkBuilding["step"], string> = {
  packages: "Getting what it needs…",
  building: "Setting it up…",
  installing: "Installing…",
};
/** Whether an install can still be cancelled: until it installs the built package. */
export const stoppable = (building: QuarkBuilding | undefined) =>
  building !== undefined && building.step !== "installing";
