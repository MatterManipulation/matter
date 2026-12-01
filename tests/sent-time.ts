/** What an engine was sent, with the time Matter ends a message with taken
 * off: `tests/message-time.test.ts` alone reads it, and a recording of an
 * engine's traffic has none. */
export const withoutTime = (text: string) =>
  text.replace(/\n*Matter: \d{4}-\d{2}-\d{2} \d{2}:\d{2} \S+ \(\w{3}\)$/, "");
