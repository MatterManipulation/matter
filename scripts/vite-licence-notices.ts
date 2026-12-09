import { join, resolve } from "node:path";
import { isVirtualInput, type ShippedFile } from "../src/sdk/build/licence-notices.ts";

const STYLE_MODULE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/;

type ViteOutput = {
  readonly type: string;
  readonly fileName: string;
  readonly isEntry?: boolean;
  readonly modules?: Readonly<Record<string, { readonly renderedLength: number }>>;
  readonly viteMetadata?: { readonly importedCss: ReadonlySet<string> };
  readonly originalFileNames?: readonly string[];
};

/** What a Vite build took in beyond its chunks' modules, from Vite's own
 * hooks, as its chunks' module records hold neither: each stylesheet's
 * `@import`s, inlined by Vite's CSS pipeline, by the PostCSS `dependency`
 * messages of each stylesheet it processes (`postcssPlugin`, for `css.postcss.plugins`),
 * and each asset a stylesheet or module names that Vite inlined as a data URL
 * rather than emitting, by the file Vite asks `build.assetsInlineLimit` about
 * (which keeps Vite's own limit). `shipped` then gives each file Vite wrote
 * into `outDir` with the files whose content is in it:
 * - a chunk, its modules with a rendered length above zero;
 * - a stylesheet a chunk imports, the chunk's style modules (whose rendered
 *   length is zero, as their text goes there) and what they `@import`;
 * - another file Vite emitted, the files it came from, named from `root`;
 * - the build's entry chunks, too, every inlined asset: Vite doesn't say
 *   which file it inlined one into, and the entries load them all. */
export function viteRecord() {
  const imported = new Map<string, readonly string[]>();
  const inlined = new Set<string>();
  const real = (id: string) => {
    const clean = id.split(/[?#]/, 1)[0] ?? "";
    return isVirtualInput(clean) ? undefined : clean;
  };
  return {
    postcssPlugin: {
      postcssPlugin: "licence-notices-imports",
      OnceExit(
        _root: unknown,
        {
          result,
        }: {
          readonly result: {
            readonly opts: { readonly from?: string };
            readonly messages: readonly { readonly type: string; readonly file?: unknown }[];
          };
        },
      ) {
        const from = real(result.opts.from ?? "");
        if (!from) return;
        imported.set(
          from,
          result.messages.flatMap((message) =>
            message.type === "dependency" && typeof message.file === "string" ? [message.file] : [],
          ),
        );
      },
    },
    assetsInlineLimit: (file: string): boolean | undefined => {
      inlined.add(file);
      return undefined;
    },
    shipped(outputs: readonly ViteOutput[], outDir: string, root: string): ShippedFile[] {
      return outputs.flatMap((output) => {
        const file = join(outDir, output.fileName);
        if (output.type !== "chunk")
          return [
            {
              file,
              inputs: (output.originalFileNames ?? []).flatMap((name) => {
                const source = real(name);
                return source ? [resolve(root, source)] : [];
              }),
            },
          ];
        const modules = Object.entries(output.modules ?? {});
        const styles = modules.flatMap(([id]) => {
          const source = real(id);
          return source && STYLE_MODULE.test(source)
            ? [source, ...(imported.get(source) ?? [])]
            : [];
        });
        return [
          {
            file,
            inputs: [
              ...modules.flatMap(([id, { renderedLength }]) => {
                const source = renderedLength > 0 ? real(id) : undefined;
                return source ? [source] : [];
              }),
              ...(output.isEntry ? inlined : []),
            ],
          },
          ...[...(output.viteMetadata?.importedCss ?? [])].map((name) => ({
            file: join(outDir, name),
            inputs: styles,
          })),
        ];
      });
    },
  };
}
