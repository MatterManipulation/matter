/** When Enter sends a message, as the person chose in Settings → Chat:
 * always; with the command key (⌘ on a Mac, Ctrl elsewhere) once the message
 * has several lines; or always with the command key. */
export const SEND_KEYS = ["enter", "mod-enter-multiline", "mod-enter"] as const;
export type SendKey = (typeof SEND_KEYS)[number];
