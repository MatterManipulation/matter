/** Puts `text` on the clipboard: a browser that refuses, or offers no
 * clipboard (a page without a secure context, as a phone's may be, has no
 * `navigator.clipboard`), rejects the promise, and nothing throws at the call. */
export const copyText = (text: string): Promise<void> =>
  Promise.resolve().then(() => navigator.clipboard.writeText(text));
