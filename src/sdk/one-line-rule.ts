/** Whether `name` is one line a person sees whole: no control character
 * and no line or paragraph break. A device's name, as it pairs or is renamed,
 * and a computer's, which a pairing posts. */
export const isOneLineName = (name: string): boolean => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name);

/** One line, with no ASCII control characters. */
export const isOneLine = (text: string) =>
  Array.from(text).every((character) => {
    const point = character.codePointAt(0) ?? 0;
    return point >= 32 && point !== 127;
  });
