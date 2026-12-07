import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
/** The kit Matter installs, and what `pnpm dev` and the app run on. */
export const KIT = resolve(root, "artifacts", "kit");
