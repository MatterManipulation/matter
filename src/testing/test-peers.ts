// Several computers that run the quark at one source, as a window under test
// reaches them without Matter: the window's own first, each computer backed by
// a `testWindowPort()` fixture, so `useEverywhere`, `On`, `useComputer`,
// `useUnreached`, `useHere`, `useNavigate`, `useOpen` and `RunOn` work as they
// do in Matter's window. Each `.window(children, options)` call creates its
// own independent window handle (route, location, navigationRequests,
// titleChanges, navigate).
import {
  type QuarkPeer,
  type QuarkPeers,
  QuarkPeersContext,
  type QuarkRuns,
  QuarkRunsContext,
  QuarkWindowContext,
} from "@matter/ui/host";
import { createElement, type ReactNode, useSyncExternalStore } from "react";
import type { ComputerIcon } from "../sdk/computer-icons.ts";
import { opensEmpty, type ViewDefinitions, viewsManifest } from "../sdk/views.ts";
import { testClient } from "./test-client.ts";
import { internalPortOf, type TestWindowPort } from "./window-port.ts";
import {
  Bound,
  routeDriver,
  type TestWindow,
  type TestWindowOptions,
  type TestWindowRequest,
} from "./window-route.ts";

/** The revision every computer of a test runs: one source. */
const TEST_REVISION = "test";

/** One computer that runs the quark, as the test gives it. */
export interface TestComputer {
  /** Its name, which is also its `on` and its ID in the test. */
  readonly name: string;
  /** Its icon: the desktop's by default. */
  readonly icon?: ComputerIcon;
  /** The `testWindowPort()` fixture backing this computer's quark run. */
  readonly port: TestWindowPort;
  /** Whether the person is at it: by default at the window's own alone. */
  readonly here?: boolean;
  /** False while its run has no entry: not bound yet or its state lost, as
   * the page names another computer's "not ready" (`useUnreached`). The
   * window's own still draws with its port. A computer away is `away`'s. */
  readonly reached?: boolean;
}

/** A navigation or open request made for a computer: in the window (`navigate`)
 * or in another of its windows (`open`). */
export interface TestPeerRequest extends TestWindowRequest {
  readonly on: string;
}

/**
 * The window's computers for a view under test, the first the window's own:
 * `window(children, { at?, quark? })` creates an independent window bound to
 * these computers with its own route, `location`, `navigationRequests`,
 * `titleChanges` and `navigate(at)`; `away(name)` holds a computer away until
 * the returned release is called; `said` holds what Matter would say in a
 * toast. Given the quark's `views`, `RunOn` is offered only on a view that
 * opens with no params, as in Matter; without, on every view.
 */
export function testPeers(
  computers: readonly [TestComputer, ...TestComputer[]],
  options: { readonly views?: ViewDefinitions } = {},
) {
  const [own] = computers;
  const ownRawPort = internalPortOf(own.port);
  const views = options.views && viewsManifest(options.views);
  const said: string[] = [];
  // The computers held away (`away`), and each change of them heard.
  const held = new Set<string>();
  const heard = new Set<() => void>();
  let version = 0;
  const changed = () => {
    version += 1;
    for (const hear of [...heard]) hear();
  };
  const namedComputer = (on: string) => computers.find((computer) => computer.name === on);
  // The page's runs: each computer the test names, by its name, which is its
  // `on`; one not reached, or held away, waits; one not named is gone.
  const runs: QuarkRuns = {
    nameOf: (on) => namedComputer(on)?.name,
    runOf: (on) => {
      const computer = namedComputer(on);
      if (!computer) return { kind: "gone" };
      return computer.reached === false || held.has(on)
        ? { kind: "waiting", revision: TEST_REVISION }
        : { kind: "reached", port: internalPortOf(computer.port), revision: TEST_REVISION };
    },
    subscribe: (hear) => {
      heard.add(hear);
      return () => void heard.delete(hear);
    },
  };
  return {
    said: said as readonly string[],
    /** Holds `name`'s computer away, as the page has a computer that is:
     * its run unreached (`useComputer().reached` false, a lasting call
     * waits), in the window's `useUnreached()`, its entry in `useEverywhere`
     * as its port last said (a call there is the port's to answer); until
     * the returned release, its computer coming back. */
    away: (name: string) => {
      held.add(name);
      changed();
      return () => {
        held.delete(name);
        changed();
      };
    },
    /** Creates an independent window bound to these computers, with optional
     * initial `at` location and `quark` scope. */
    window(children: ReactNode, windowOptions?: TestWindowOptions): TestWindow<TestPeerRequest> {
      const route = routeDriver<TestPeerRequest>(windowOptions?.at, (request) => ({
        ...request,
        on: own.name,
      }));
      const peerOf = (computer: TestComputer, index: number): QuarkPeer => ({
        on: computer.name,
        computer: computer.name,
        name: computer.name,
        icon: computer.icon ?? "desktop",
        installation: computer.name,
        port: internalPortOf(computer.port),
        here: computer.here ?? index === 0,
        scope: (inner) => inner,
        hold: () => () => {},
        navigate: (at) => {
          route.navigationRequests.push({ ...at, on: computer.name, how: "navigate" });
          if (index === 0) route.navigate(at);
        },
        open: (at, openOptions) =>
          void route.navigationRequests.push({
            ...at,
            ...(openOptions?.mini ? { mini: true as const } : {}),
            on: computer.name,
            how: "open",
          }),
      });
      const peersNow = (): QuarkPeers => ({
        owner: {
          on: own.name,
          computer: own.name,
          name: own.name,
          icon: own.icon ?? "desktop",
          installation: own.name,
          here: own.here ?? true,
        },
        all: computers.flatMap((computer, index) =>
          computer.reached === false ? [] : [peerOf(computer, index)],
        ),
        unreached: computers.flatMap((computer, index) =>
          held.has(computer.name) || (index > 0 && computer.reached === false)
            ? [{ on: computer.name, name: computer.name }]
            : [],
        ),
        opensEmpty: (view) => (views ? opensEmpty(views, view) : true),
        reading: () => () => {},
        say: (words) => void said.push(words),
      });
      let snapshotVersion = -1;
      let snapshot = peersNow();
      const getPeers = () => {
        if (snapshotVersion !== version) {
          snapshot = peersNow();
          snapshotVersion = version;
        }
        return snapshot;
      };
      const drawn = createElement(
        QuarkRunsContext.Provider,
        { value: runs },
        createElement(
          QuarkWindowContext.Provider,
          { value: ownRawPort },
          createElement(
            Peers,
            { subscribe: runs.subscribe, peers: getPeers },
            createElement(Bound, { client: testClient(), children }),
          ),
        ),
      );
      const element = route.element(drawn, windowOptions?.quark);
      return {
        element,
        get location() {
          return route.location();
        },
        navigationRequests: route.navigationRequests,
        titleChanges: route.titleChanges,
        navigate: route.navigate,
      };
    },
  };
}

/** The window's peers, provided anew as a computer goes away or comes back. */
function Peers({
  subscribe,
  peers,
  children,
}: {
  subscribe: (changed: () => void) => () => void;
  peers: () => QuarkPeers;
  children?: ReactNode;
}) {
  const now = useSyncExternalStore(subscribe, peers);
  return createElement(QuarkPeersContext.Provider, { value: now }, children);
}
