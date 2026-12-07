import { packKit } from "../scripts/kit-build.mjs";
import { TEST_KIT } from "../scripts/kit-paths.mjs";

// Only `builds` tests unpack TEST_KIT (`tests/kit.test.ts` and
// `tests/computer-install-screenshot-join.test.ts`). Keeping the ~14 s pack
// scoped to the `builds` project keeps `matter`, `electron`, and `built` runs
// free of kit-packaging startup overhead.
export default async function setup() {
  await packKit(TEST_KIT);
}
