/**
 * Brand logo. Two raster variants are rendered and CSS (globals.css) shows
 * the one matching the active theme, so there is no flash or hydration
 * mismatch. Light uses the transparent black-text mark; dark uses the oval
 * badge. The oval's artwork is smaller inside its canvas, so the dark image
 * is scaled up (DARK_SCALE) to make the wordmark match the light one.
 * `height` is the light variant's height and the wrapper's height; the taller
 * dark badge overflows it symmetrically, so keep ~(DARK_SCALE-1)/2*height of
 * free space above and below. `mark` adds the square icon shown in the tablet rail.
 */
const DARK_SCALE = 1.4;

export function Logo({
  height,
  className = "",
  mark = false,
}: {
  height: number;
  className?: string;
  mark?: boolean;
}) {
  const dark = Math.round(height * DARK_SCALE);
  return (
    <span className={`logo ${className}`} style={{ height }}>
      <img className="logo-light" src="/logo-light.png" height={height} alt="TELE" />
      <img className="logo-dark" src="/logo-dark.png" height={dark} alt="" aria-hidden="true" />
      {mark ? <img className="logo-mark" src="/logo-mark.png" width={32} height={32} alt="" aria-hidden="true" /> : null}
    </span>
  );
}
