import { useSidebar } from "@matter/ui";
import type { ReactNode } from "react";

/** A sidebar built where its layout is made, handed the layout's `picked`
 * from inside it: each place its navigation goes to says it was picked. */
export function SidebarPicks({ children }: { children: (picked: () => void) => ReactNode }) {
  return children(useSidebar().picked);
}
