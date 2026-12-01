/**
 * Runs `work` when asked, never two at once: asked again while one runs, it
 * runs once more when that one ends, however many times it was asked. The run
 * in flight reads `stale()` to learn a newer one waits, and stops writing.
 */
export function latestOnly(work: (stale: () => boolean) => Promise<void>): () => void {
  let running = false;
  let again = false;
  const start = () => {
    running = true;
    again = false;
    void work(() => again).finally(() => {
      running = false;
      if (again) start();
    });
  };
  return () => {
    if (running) again = true;
    else start();
  };
}
