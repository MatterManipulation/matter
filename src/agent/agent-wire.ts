import type { FromAgent } from "./protocol.ts";

export function send(message: FromAgent) {
  if (!process.connected || !process.send) return;
  try {
    process.send(message);
  } catch {
    // Main is gone; the disconnect handler ends this process.
  }
}
/** Main is the one writer that rotates the agent's log. */
export const log = {
  write(text: string, detail?: string) {
    send({ type: "log", text, ...(detail ? { detail } : {}) });
  },
};
