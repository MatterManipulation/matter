import { generate } from "lean-qr";
import { toSvgPath } from "lean-qr/extras/svg";
import { useMemo } from "react";

/** The clear margin a camera needs around a QR code, in its squares. */
const QUIET = 4;

/** `link` as a QR code: dark squares on a white tile, its clear margin in the tile. */
export function PairingCode({ link }: { link: string }) {
  const code = useMemo(() => generate(link), [link]);
  const side = code.size + QUIET * 2;
  return (
    <svg
      className="pairing-code"
      viewBox={`${-QUIET} ${-QUIET} ${side} ${side}`}
      role="img"
      aria-label="QR code of the link"
      shapeRendering="crispEdges"
    >
      <path d={toSvgPath(code)} fill="currentColor" />
    </svg>
  );
}
