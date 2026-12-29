export function buildKitCli(outfile?: string): Promise<string[]>;
export function buildTesting(): Promise<{ inputs: string[] }>;
export function packKit(out?: string): Promise<void>;
export function buildUi(
  outfile: string,
): Promise<import("esbuild").BuildResult<{ metafile: true }>>;
