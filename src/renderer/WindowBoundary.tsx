import { Button, ListState, ProblemNotice } from "@matter/ui";
import { Component, type ReactNode } from "react";
import type { WindowId } from "./window-area.ts";
import { windowDrawn, windowFailed } from "./window-failures.ts";

interface BoundaryProps {
  id: WindowId;
  /** The computer the window is of (`WindowArea.computers`), none for one of no computer. */
  owner: string | undefined;
  name: string;
  onClose(): void;
  children: ReactNode;
}

/**
 * One window's body, which a throw while drawing it takes down alone: the
 * window says it stopped working, with Close, which takes it out of the kept
 * window area, and the rest of the page goes on. Its failure is the
 * window's for one computer: shown for another, it draws afresh. A window
 * drawn well stays mounted as it changes computer, as a window does
 * (`useKeptCode`). Its failures in a row are kept by window and computer
 * (`window-failures.ts`), so one that fails as the page starts twice in a row
 * starts closed. React has already written what was thrown to the page's log.
 */
export class WindowBoundary extends Component<
  BoundaryProps,
  { failed: boolean; owner: string | undefined }
> {
  override state = { failed: false, owner: this.props.owner };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  /** A failure for one computer ends as the window shows another's. */
  static getDerivedStateFromProps(
    props: BoundaryProps,
    state: { failed: boolean; owner: string | undefined },
  ) {
    return props.owner === state.owner ? null : { failed: false, owner: props.owner };
  }
  override componentDidCatch() {
    windowFailed(this.props.id, this.props.owner);
  }
  override componentDidMount() {
    if (!this.state.failed) windowDrawn(this.props.id, this.props.owner);
  }
  override componentDidUpdate(before: BoundaryProps) {
    if (before.owner !== this.props.owner && !this.state.failed)
      windowDrawn(this.props.id, this.props.owner);
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <ListState>
        <ProblemNotice problem={{ message: `${this.props.name} stopped working` }} />
        <Button onClick={this.props.onClose}>Close {this.props.name}</Button>
      </ListState>
    );
  }
}
