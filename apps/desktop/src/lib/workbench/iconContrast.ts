/**
 * How readable a desktop icon's label is, as a number rather than an opinion.
 *
 * The label is white text on whatever picture the session chose, and white text on a light picture
 * is the one state a wallpaper can produce that is genuinely unreadable — a photograph of snow, a
 * pale gradient, a bright screenshot. The five-phase fix ("on a picture the chrome is white") is
 * right and does not reach that case: at 95% white over a white backdrop the ratio is 1.00, and at
 * 100% it is still 1.00. Opacity was never the problem. The backdrop is.
 *
 * So this module holds the one number that fixes it and the arithmetic that says why: the label
 * carries a plate behind it on a picture, and the plate's alpha is chosen as the smallest that
 * clears WCAG AA (4.5:1) against the worst backdrop the desk can produce — pure white.
 *
 * The measurement (each value against the plate it is drawn on, black plate over the backdrop):
 *
 * | plate alpha | white text on the plate over a white picture |
 * |-------------|---------------------------------------------|
 * | 0.45        | 3.36:1                                      |
 * | 0.50        | 3.95:1                                      |
 * | 0.55        | 4.74:1                                      |
 * | 0.58        | 5.33:1 (chosen: clears AA with margin)      |
 * | 0.60        | 5.74:1                                      |
 *
 * Against the desk's own gradients the same plate measures far higher (7.3:1 to 19.3:1 depending on
 * the wallpaper), so the white-picture case is the one that decides the number and every other
 * backdrop is a bonus.
 *
 * The plate is drawn on a picture only. On the plain surface the label is the theme's own
 * foreground on the theme's own background, which needs no help and would look wrong with a dark
 * pill behind it.
 */

/**
 * The label plate's alpha, black, on a picture — the smallest step that clears AA against white.
 *
 * Exported rather than written into the component's class list so the measurement above has one
 * home: a spec recomputes the ratio from this number, and making the plate fainter turns that spec
 * red rather than quietly lowering the floor.
 */
export const LABEL_PLATE_ALPHA = 0.58;

/**
 * The plate's background, as CSS: black at {@link LABEL_PLATE_ALPHA} over whatever is behind it.
 *
 * `--semi-black` rather than a literal, because the desktop's chrome names its colours through the
 * Semi layer and a literal here would be the one colour in the pane that does not.
 */
export const LABEL_PLATE_BACKGROUND = `color-mix(in srgb, rgba(var(--semi-black), 1) ${LABEL_PLATE_ALPHA * 100}%, transparent)`;

/** One channel of sRGB, linearised the way WCAG computes relative luminance. */
function linear(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an RGB triplet in 0-255. */
export function relativeLuminance(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map(linear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two RGB triplets in 0-255. Never below 1. */
export function contrastRatio(
  first: readonly [number, number, number],
  second: readonly [number, number, number],
): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  const [high, low] = a >= b ? [a, b] : [b, a];
  return (high + 0.05) / (low + 0.05);
}

/** A colour composited over another at an alpha, as a browser would: the plate over the picture. */
export function composite(
  over: readonly [number, number, number],
  alpha: number,
  under: readonly [number, number, number],
): [number, number, number] {
  return [
    Math.round(alpha * over[0] + (1 - alpha) * under[0]),
    Math.round(alpha * over[1] + (1 - alpha) * under[1]),
    Math.round(alpha * over[2] + (1 - alpha) * under[2]),
  ];
}

/** The two colours the arithmetic is about, named once so the spec and a reader share them. */
export const LABEL_TEXT_RGB = [255, 255, 255] as const;
export const LABEL_PLATE_RGB = [0, 0, 0] as const;
