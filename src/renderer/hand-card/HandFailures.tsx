import { type Asker, AskerRing, Sheet, useEscapeLayer } from "@matter/ui/host";
import type { ReactNode } from "react";
import type { QuarkInstallFailure } from "../../sdk/desktop.ts";
import { sentence } from "../../sdk/errors.ts";

/** Every install that failed, on a sheet from the phone's one line for them:
 * each with why, and its one act where it has one. */
export function HandFailures({
  title,
  failed,
  askerOf,
  actOf,
  onClose,
}: {
  title: string;
  failed: readonly QuarkInstallFailure[];
  askerOf(quark: string): Asker;
  actOf(failure: QuarkInstallFailure): ReactNode;
  onClose(): void;
}) {
  useEscapeLayer(onClose);
  return (
    <Sheet name={title} onClose={onClose}>
      <ul className="hand-failures">
        {failed.map((failure) => (
          <li key={failure.id} className="hand-failure">
            <AskerRing asker={askerOf(failure.quark)} wants="none" />
            <span className="hand-card-words">
              <span className="hand-card-name">
                <span>{failure.title}</span>
              </span>
              <span className="hand-failure-why">{sentence(failure.reason)}</span>
            </span>
            {actOf(failure)}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
