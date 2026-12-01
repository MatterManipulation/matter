/**
 * A message's place among those waiting: whole numbers compared one by one,
 * a shorter place first where one runs out.
 */
export type QueuePosition = readonly number[];

export function comparePlaces(a: QueuePosition, b: QueuePosition): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const [left, right] = [a[index] ?? 0, b[index] ?? 0];
    if (left !== right) return left - right;
  }
  return a.length - b.length;
}
