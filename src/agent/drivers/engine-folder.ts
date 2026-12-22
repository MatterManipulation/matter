import { posix, win32 } from "node:path";

/** The folder an engine's own `variable` names, or undefined when it is
 * unset or blank, as the engines take it. Windows's names ignore case. */
export function engineFolder(
  env: Readonly<Record<string, string | undefined>>,
  variable: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const windows = platform === "win32";
  const configured = Object.entries(env)
    .find(([name]) => (windows ? name.toUpperCase() : name) === variable)?.[1]
    ?.trim();
  return configured ? (windows ? win32 : posix).resolve(configured) : undefined;
}
