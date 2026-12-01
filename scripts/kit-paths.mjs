import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
/** The kit Matter installs, and what `pnpm dev` and the app run on. */
export const KIT = resolve(root, "artifacts", "kit");
/** The kit tests run on, packed apart from Matter's: a test run in a checkout
 * whose Matter runs leaves that Matter's kit as its build made it. */
export const TEST_KIT = resolve(root, "artifacts", "test-kit");
