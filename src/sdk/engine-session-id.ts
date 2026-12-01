/** An engine's whole session ID may be a path. Windows' extended paths reach
 * 32,767 UTF-16 units, at most that many code points. Keep it whole to resume. */
export const ENGINE_SESSION_ID_LIMIT = 32_767;
