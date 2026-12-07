import type {
  LicenceException,
  LicenceNoticesResult,
  ShippedFile,
} from "../src/sdk/build/licence-notices.ts";

interface Built {
  readonly inputs: string[];
  readonly shipped: ShippedFile[];
}

export function buildVendor(
  outdir?: string,
  startupEntries?: readonly string[],
): Promise<import("esbuild").BuildResult<{ metafile: true }>>;
export function buildRenderer(options?: { quiet?: boolean }): Promise<Built>;
export function serverProgram(
  outfile: string,
  define: Record<string, string>,
): import("esbuild").BuildOptions & { metafile: true };
export function writeMatterNotices(
  shipped: readonly ShippedFile[],
  options?: { exceptions?: readonly LicenceException[]; dist?: string; supplied?: string },
): Promise<LicenceNoticesResult>;
export function checkMatterNotices(files: string): Promise<void>;
