import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";

const SeenContext = createContext<((id: string) => () => void) | null>(null);
const OnScreenContext = createContext(false);

/**
 * One computer's count of what of its quarks shows: windows, Settings pages
 * and drawn gluons, each holding its own lease, so one leaving can't release
 * another's. It tells that computer the set while the page shows, and none
 * while it is hidden, once per change however many leases changed together.
 */
export class SeenLeases {
  private readonly leases = new Map<symbol, string>();
  private sent: string | undefined;
  private telling = false;
  constructor(private readonly send: (ids: string[]) => Promise<void>) {}
  hold = (id: string): (() => void) => {
    const lease = Symbol();
    this.leases.set(lease, id);
    this.tell();
    return () => {
      this.leases.delete(lease);
      this.tell();
    };
  };
  /** Follows the page showing and hiding, until the answer is called. */
  watch(): () => void {
    const changed = () => this.tell();
    document.addEventListener("visibilitychange", changed);
    this.tell();
    return () => document.removeEventListener("visibilitychange", changed);
  }
  private tell() {
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => {
      this.telling = false;
      // One string, so an equal set sent again changes nothing.
      const key = document.hidden ? "" : [...new Set(this.leases.values())].sort().join("\n");
      if (key === this.sent) return;
      this.sent = key;
      void this.send(key ? key.split("\n") : []).catch(() => {});
    });
  }
}

/** The page's own computer's count, for what it draws. */
export function SeenQuarks({
  send,
  children,
}: {
  send: (ids: string[]) => Promise<void>;
  children: ReactNode;
}) {
  const [leases] = useState(() => new SeenLeases(send));
  useEffect(() => leases.watch(), [leases]);
  return <SeenContext value={leases.hold}>{children}</SeenContext>;
}

/** What draws inside counts on `leases`: one computer's, shared by all its windows. */
export function SeenOn({ leases, children }: { leases: SeenLeases; children: ReactNode }) {
  return <SeenContext value={leases.hold}>{children}</SeenContext>;
}

/** A window's on-screen lifetime, shared by its owner and anything it draws. */
export function QuarkOnScreen({
  id,
  onScreen,
  children,
}: {
  id: string | undefined;
  onScreen: boolean;
  children: ReactNode;
}) {
  return (
    <OnScreenContext value={onScreen}>
      <SeenQuark id={id} />
      {children}
    </OnScreenContext>
  );
}

function SeenQuark({ id }: { id: string | undefined }) {
  useSeenQuark(id);
  return null;
}

/** A mounted owner's view counts only while its containing window shows.
 * A gluon also supplies whether its own box is in view. */
export function useSeenQuark(id: string | undefined, drawn = true) {
  const hold = useContext(SeenContext);
  const onScreen = useContext(OnScreenContext);
  useLayoutEffect(
    () => (id && onScreen && drawn ? hold?.(id) : undefined),
    [hold, id, onScreen, drawn],
  );
}
