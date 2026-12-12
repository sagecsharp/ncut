/**
 * seamless loops: things that repeat (looping text and clip motions, effects that repeat on their own) stretch their
 * cycle a little so a whole number of cycles fits the clip. the frame after the last one is then the first frame again,
 * wherever the clip ends. pure: no dom.
 */

/**
 * the period closest to `period` that fits a whole number of times (at least once) into `length`. a period or a length
 * that is not a positive number comes back as it was.
 */
export function fitPeriod(period: number, length: number): number {
  if (!(period > 0) || !(length > 0) || !Number.isFinite(period) || !Number.isFinite(length)) return period;
  const n = Math.max(1, Math.round(length / period));
  return length / n;
}

/**
 * the same for a rate (repeats per second, `scale` = cycles of the look per unit of the rate, see EffectDef.sync).
 * a rate of 0 stays still, a negative rate keeps its direction.
 */
export function fitRate(rate: number, scale: number, length: number): number {
  const per = Math.abs(rate * scale);
  if (!(per > 0) || !Number.isFinite(per)) return rate;
  return (Math.sign(rate) * (1 / fitPeriod(1 / per, length))) / Math.abs(scale);
}
