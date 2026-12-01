/** The string literals of the module `code` that are the SDK's words: whole, unescaped, naming Claude. */
export function wordsIn(code: string): Set<string>;
/** What of Claude's SDK the app at `app` holds: none, in a Matter one may ship. */
export function claudeSdkIn(app: string): Promise<string[]>;
