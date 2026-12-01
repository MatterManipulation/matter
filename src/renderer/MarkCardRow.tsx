import type { ReactNode } from "react";

/** The two cards hanging from the mark share one row: a sign, words and actions. */
export function MarkCardRow({
  icon,
  title,
  body,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      {icon}
      <span className="waiting-line-text">
        <span className="waiting-line-who">{title}</span>
        {body && <span className="waiting-line-ask">{body}</span>}
      </span>
      {children}
    </>
  );
}
