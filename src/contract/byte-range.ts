/** The bytes a `Range` header asks of a file of `size` bytes, as one span
 * (`bytes=0-499`, `bytes=500-`, `bytes=-500`), both ends included; undefined
 * for no header, several spans, or a span past the file's end, which the
 * whole file answers. */
export function byteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | undefined {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  const [first, last] = [match?.[1], match?.[2]];
  if (!first && !last) return undefined;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start <= end ? { start, end } : undefined;
}
