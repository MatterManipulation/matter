// Completion is a rendered state, not a fixed number of frames. The harness's
// hook deadline only guards a crashed renderer or a surface/input that never arrives.
export async function drawn<T>(read: () => T | undefined): Promise<T> {
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
  }
}

export function surface<T extends Element>(find: () => T | null): Promise<T> {
  return drawn(() => {
    const element = find();
    if (!element?.isConnected) return undefined;
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 ? element : undefined;
  });
}

export const atSize = (width: number, height: number) =>
  drawn(() =>
    Math.abs(innerWidth - width) < 1 && Math.abs(innerHeight - height) < 1 ? true : undefined,
  );

Object.assign(window, { atSize });
