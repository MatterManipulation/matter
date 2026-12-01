// The trusted release keys each LOADER_VERSION shipped with: their IDs and a
// sha256 of their public halves (`keySet`, scripts/release-files.ts). A row
// is filled once, when its loader's keys are made, and never edited after:
// tests/release-files.test.ts fails while src/updates/release-keys.ts holds
// another set than the last row, until LOADER_VERSION rises with a new row.
export const RELEASE_KEY_SETS: Readonly<
  Record<number, { readonly ids: readonly string[]; readonly sha256: string } | null>
> = {
  // The first public release's: release-1 and backup-1.
  1: {
    ids: ["backup-1", "release-1"],
    sha256: "453e97da2944a788a0f121dfdb59929835ba37090e605b5176b9b14bdb79de40",
  },
};
