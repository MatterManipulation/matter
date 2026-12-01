export const KIT_CLI: string;
export function buildKitCli(outfile?: string): Promise<string[]>;
export function buildTesting(): Promise<{ inputs: string[] }>;
export function packKit(out?: string): Promise<string[]>;
export function buildUi(
  outfile: string,
): Promise<import("esbuild").BuildResult<{ metafile: true }>>;
