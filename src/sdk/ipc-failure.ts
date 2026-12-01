/** The key a request's answer carries its failure under, in place of a reply:
 * what main threw, as the person reads it, which the preload hands the window
 * as the request's rejection. An error thrown across IPC would reach it as
 * Electron's own line, its code and next step lost, and an Error's own fields
 * don't cross into the window: data does. */
export const IPC_FAILURE = "matterFailure";

/** A request's failure as main answered it. */
export interface IpcFailure {
  [IPC_FAILURE]: true;
  code?: string;
  message: string;
  guidance?: string;
  /** A coded failure's fields, among them where a call got to, as the page
   * reads it: it may have run (`mayHaveRun`), or surely didn't and can go
   * later (`notNow`). */
  detail?: { readonly [key: string]: unknown };
}

/** What a person reads of a request that failed for a reason nobody declared:
 * a bug, whose cause is in a log. Main's edge says it, and so does the window
 * for a bug of its own in a request. */
export const UNEXPECTED_MESSAGE = "Matter couldn't do that";

export const isIpcFailure = (value: unknown): value is IpcFailure =>
  typeof value === "object" &&
  value !== null &&
  (value as Record<string, unknown>)[IPC_FAILURE] === true &&
  typeof (value as Record<string, unknown>).message === "string";
