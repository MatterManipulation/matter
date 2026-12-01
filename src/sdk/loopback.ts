// The one rule for what is a computer's own loopback as an address is
// written, shared by the view of another computer's `localhost`, the shell
// that holds it, and the server's listener that carries it.

/** Whether `hostname`, as a URL gives it, is written as loopback: `localhost`
 * or a name under it, 127.0.0.0/8, or ::1. A name that only resolves there
 * is not: nothing here looks a name up. */
const loopbackHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host === "[::1]"
  );
};

/** The unspecified addresses, which a dev server prints for every address. */
const UNSPECIFIED = new Set(["0.0.0.0", "[::]"]);

/** `url` with an unspecified host read as `localhost`, whatever its scheme (a
 * page's WebSocket too); `url` itself otherwise. Read so before any check of
 * an address, by everything that checks one. */
export const specified = (url: URL): URL => {
  if (!UNSPECIFIED.has(url.hostname)) return url;
  const local = new URL(url);
  local.hostname = "localhost";
  return local;
};

/** `address` as an http or https URL whose host is written as loopback, an
 * unspecified one read as `localhost` (`specified`), or none. */
export const loopbackUrl = (address: string): URL | undefined => {
  let url: URL;
  try {
    url = specified(new URL(address));
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  return loopbackHost(url.hostname) ? url : undefined;
};

/** The port `url` reaches, its scheme's own when it names none. */
export const portOf = (url: URL): number =>
  url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;

const PARTITION = /^loopback:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The in-memory session of the views of computer `computer`'s loopback: one
 * per computer, apart from every profile and from Matter's page. */
export const loopbackPartition = (computer: string): string => `loopback:${computer}`;

/** The computer a view's partition is for, or none for any other partition. */
export const partitionComputer = (partition: string | undefined): string | undefined =>
  PARTITION.exec(partition ?? "")?.[1];

/** How the address and its computer read to the person: "studio's localhost:5173". */
export const loopbackLabel = (computer: string, url: URL): string =>
  `${computer}'s ${url.host}${url.pathname === "/" ? "" : url.pathname}`;
