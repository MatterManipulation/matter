import type { InstalledQuarkSummary, QuarkReview } from "../src/sdk/desktop.ts";
import type { MarketplaceQuarkView, MarketplaceView } from "../src/sdk/marketplace.ts";

export const url = "git@bitbucket.org:team/quarks.git";
export const entry = {
  folder: "pdf",
  tree: "b".repeat(40),
  quark: { id: "pdf", title: "PDF", version: "1.0.0", summary: "Read and annotate documents." },
  readme: true,
  screenshots: 1,
} satisfies MarketplaceQuarkView;
export const marketplace: MarketplaceView = {
  url,
  ref: "release",
  official: false,
  name: "Team",
  read: { state: "read", commit: "c".repeat(40), quarks: [entry] },
};
export const installed: InstalledQuarkSummary = {
  ...entry.quark,
  installation: "installation-pdf",
  source: {
    kind: "git",
    url,
    path: "pdf",
    ref: "release",
    commit: "a".repeat(40),
    // The folder as the marketplace lists it now: no update.
    tree: entry.tree,
  },
  revision: "a".repeat(64),
  enabled: true,
  dataFolder: "/matter/quarks/pdf",
};
/** The marketplace entry as the window asks for it. */
export const source = { url, ref: "release", path: "pdf" };
export const review: QuarkReview = {
  id: "review-pdf",
  kind: "install",
  folder: "/tmp/matter-source-pdf/quark",
  quark: entry.quark,
  source: { kind: "git", ...source, commit: "c".repeat(40), tree: entry.tree },
  permissions: [],
};
