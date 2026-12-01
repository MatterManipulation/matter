/** `value` as one word a shell takes on `platform`, quoted where it must be:
 * single quotes on macOS and Linux, double quotes for cmd and PowerShell. */
export function shellWord(value: string, platform: NodeJS.Platform): string {
  // cmd and PowerShell both take a double-quoted word; a home path never holds a quote there.
  if (platform === "win32") return /[\s&()^]/.test(value) ? `"${value}"` : value;
  return /^[\w./:@%+=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
