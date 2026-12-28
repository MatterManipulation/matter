/** How many times a client asks again while Matter answers that it is
 * starting: its endpoint listens, and writes the address `mcp.json` names,
 * before its routes are attached (`EndpointAccess`), and says "starting"
 * (503, with `retry-after`) until then, as `matter-quark dev` waits for. */
const ASKED_WHILE_STARTING = 10;

/** What a client says of itself as it connects. */
export const INITIALIZE = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};

/** A session of an outside client's at Matter's endpoint, minted by its
 * `initialize`, as every outside client needs one: the header each later
 * request of that client carries. A 503 that says when to try again is
 * tried again then, as a real client does. */
export async function outsideSession(url: string, token: string): Promise<Record<string, string>> {
  for (let asked = 1; ; asked++) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: INITIALIZE,
      }),
    });
    const said = await response.text();
    const key = response.headers.get("mcp-session-id");
    if (key) return { "mcp-session-id": key };
    const retryAfter = response.headers.get("retry-after");
    const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
    if (response.status !== 503 || !(seconds >= 0) || asked >= ASKED_WHILE_STARTING)
      throw new Error(`No session minted (${response.status}): ${said}`);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

/** One request of Matter's endpoint, as the client `token` and `session` say:
 * its result. */
export async function mcpRequest(
  url: string,
  { token, session = {} }: { token: string; session?: Record<string, string> },
  method: string,
  params?: unknown,
) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...session,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`${method} answered ${response.status}`);
  return (await response.json()).result;
}
