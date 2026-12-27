import { encode } from "uqr";

/** The empty border a phone's camera needs around a code, in modules, from the QR standard. */
const QUIET_ZONE = 4;

/** A QR code as one SVG path, a run of dark modules at a time, and the box to draw it in. */
export function qrCode(text: string): { readonly path: string; readonly viewBox: string } {
  const { data, size } = encode(text, { border: 0, ecc: "M" });
  let path = "";
  for (const [y, row] of data.entries()) {
    let x = 0;
    while (x < size) {
      const start = x;
      while (row[x] === true) {
        x += 1;
      }
      const length = x - start;
      if (length > 0) {
        path += `M${start} ${y}h${length}v1h-${length}z`;
      }
      x += 1;
    }
  }
  const side = size + 2 * QUIET_ZONE;
  return { path, viewBox: `${-QUIET_ZONE} ${-QUIET_ZONE} ${side} ${side}` };
}
