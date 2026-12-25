/**
 * The beam's travel curve: `cubic-bezier(.45, 0, .2, 1)`, the one the 0.2.2
 * stylesheet animated. The ported view cannot hand a CSS timing function to the
 * host, so the same curve is evaluated here, in frame maths.
 */
const X1 = 0.45;
const Y1 = 0;
const X2 = 0.2;
const Y2 = 1;

/** One axis of the cubic at parameter `at` in [0, 1]. */
function axis(one: number, two: number, at: number): number {
  const rest = 1 - at;
  return 3 * rest * rest * at * one + 3 * rest * at * at * two + at * at * at;
}

/**
 * The curve's output for `progress` in [0, 1], clamped like a CSS timing
 * function: the x axis is solved for the parameter, then read on the y axis.
 * Bisection suffices because both control x values are inside [0, 1], which
 * makes x monotonic in the parameter.
 */
export function easeBezier(progress: number): number {
  if (!Number.isFinite(progress)) return 0;
  const target = Math.min(1, Math.max(0, progress));
  if (target === 0 || target === 1) return target;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 30; step += 1) {
    const middle = (low + high) / 2;
    if (axis(X1, X2, middle) < target) low = middle;
    else high = middle;
  }
  return axis(Y1, Y2, (low + high) / 2);
}
