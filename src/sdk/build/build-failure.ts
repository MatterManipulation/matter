import { MATTER_TOOLS } from "../matter-names.ts";

/** What every refusal of a build says, whichever process refuses it: the
 * person reads only that the quark doesn't build; what failed and what the
 * tools said are its `detail.report`. */
export const BUILD_FAILED = ["QUARK_BUILD_FAILED", "The quark doesn't build"] as const;

/** An agent's next step where the quark's own code doesn't fit the kit: its
 * backend, its window or its tests fail on the code, or on a kit API Matter's
 * kit no longer has. */
export const KIT_GUIDANCE = `Fix each error at the file and line the report names, in the backend, the window or the tests, reading ${MATTER_TOOLS.quarkGuide} for how this kit's parts are used.`;
