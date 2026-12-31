/**
 * Today's date on THIS computer's clock, as YYYY-MM-DD. `toISOString()` would give the UTC date,
 * which is already tomorrow on a Central-time evening.
 * @param {Date} [now]
 */
export function localDate(now = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
