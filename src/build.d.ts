/** Computed independently from the shell IPC contract's source graph. */
declare const __MATTER_BUILD__: string;
/** A test build's own site, which it fetches its updates and Matter's own
 * marketplace from; empty in every other build. */
declare const __MATTER_TEST_SITE__: string;
/** A test build's throwaway release keys, as JSON, which its loader trusts
 * in place of the real ones (MATTER_TEST_RELEASE_KEYS, only with
 * MATTER_TEST_SITE); empty in every other build. Only the loader is built
 * with it: a loader built without it reads none. */
declare const __MATTER_TEST_RELEASE_KEYS__: string;
/** What quark packages share with this Matter at run time, as its build
 * resolved them (`scripts/package-runtime.ts`). */
declare const __MATTER_RUNTIME__: string;
