import { Button, ListState, ProblemNotice } from "@matter/ui";
import { Component, type ReactNode, useEffect } from "react";

/**
 * What Matter's window shows when its own page throws while drawing: a bug,
 * as a fact's stream that failed (`latest`). The page is gone from under it,
 * so the one way on is the page again: Reload reads every fact anew. React
 * has already written what was thrown to the page's log. The page's own Back
 * went with it, so the system's Back leaves the app, as it does from home.
 */
/** Back from a page that stopped working: the app may leave (`back`). Set
 * after the page that went has taken its own away (effects of what is gone
 * end before new ones start). */
function LeavesOnBack() {
  useEffect(() => {
    const leaves = () => false;
    window.matterBack = leaves;
    return () => {
      if (window.matterBack === leaves) delete window.matterBack;
    };
  }, []);
  return null;
}

export class ShellBoundary extends Component<
  { children: ReactNode; onReload?: () => void },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <ListState>
        <LeavesOnBack />
        <ProblemNotice problem={{ message: "Matter's window stopped working" }} />
        <Button onClick={this.props.onReload ?? (() => location.reload())}>Reload</Button>
      </ListState>
    );
  }
}
