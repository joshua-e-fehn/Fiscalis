/**
 * A position's quantity as the positions tables show it (PositionParts.tsx
 * formatQuantity): compact above a thousand ("1.25K", "2.50M"), six
 * decimals below one, exponential below a millionth, whole numbers as they
 * are, else two decimals. The thresholds read the magnitude, so a short
 * position (a negative quantity, options.ts optionSide) reads like a long
 * one with a minus: -1 is "-1", -2500 is "-2.50K", never "-1.00e+0".
 *
 * Framework-free: imported by the app and vitest.
 */
export function quantityText(value: number): string {
  const size = Math.abs(value);
  if (size >= 1_000_000) return (value / 1_000_000).toFixed(2) + "M";
  if (size >= 1000) return (value / 1000).toFixed(2) + "K";
  if (size < 0.000001) return value.toExponential(2);
  if (size < 1) return value.toFixed(6);
  if (Number.isInteger(value)) return value.toString();
  return value.toFixed(2);
}
