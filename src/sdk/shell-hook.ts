import type { QuarkDescriptor } from "./contracts.ts";

/** The service name of Matter's `Shell` hook (`backend/services.ts`), which
 * no service of a quark's own takes: a quark whose manifest lists
 * `<id>.shell` serves the hook. */
export const SHELL_HOOK = "shell";

/** Where Matter routes the hook of the quark `quarkId`, as its manifest lists it. */
export const shellRoute = (quarkId: string): string => `${quarkId}.${SHELL_HOOK}`;

/** The most shell code one run takes, in code points: the hook's bound, and
 * the bound of the window's request for it. */
export const SHELL_CODE_MAX = 32_000;

/** Who runs shell code now: the one running quark that serves the hook, or,
 * when there isn't exactly one, every running quark that does. */
export type ShellServing =
  | { readonly kind: "one"; readonly quark: QuarkDescriptor }
  | { readonly kind: "none" }
  | {
      readonly kind: "several";
      readonly quarks: readonly [QuarkDescriptor, QuarkDescriptor, ...QuarkDescriptor[]];
    };

/** Who of `quarks` runs shell code now, by their manifests' services: Run is
 * offered, and runs, only while it is one. */
export function shellServing(quarks: readonly QuarkDescriptor[]): ShellServing {
  const serving = quarks.filter(
    ({ status, manifest }) =>
      status === "ready" && manifest.services?.[shellRoute(manifest.id)] !== undefined,
  );
  const [quark, second, ...more] = serving;
  if (!quark) return { kind: "none" };
  return second ? { kind: "several", quarks: [quark, second, ...more] } : { kind: "one", quark };
}
