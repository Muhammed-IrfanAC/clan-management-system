/**
 * The rating day (pure, client-safe): ratings are taken once a day as of 06:00 UTC
 * (ratingSnapshot.ts), and a day runs from one 06:00 UTC to the next.
 */

/** The hour (UTC) a rating day starts and its ratings are taken. */
export const SNAPSHOT_HOUR_UTC = 6;

/** The rating day `now` falls in: the latest 06:00 UTC at or before it. */
export function ratingDay(now: number): { day: string; asOf: number } {
  const d = new Date(now);
  let asOf = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), SNAPSHOT_HOUR_UTC);
  if (asOf > now) asOf -= 86_400_000;
  return { day: new Date(asOf).toISOString().slice(0, 10), asOf };
}

/** "Ratings as of 3 Dec, 06:00 UTC." for a page header; empty when unknown. */
export function ratingsAsOfText(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const day = new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const hour = new Date(t).toISOString().slice(11, 16);
  return `Ratings as of ${day}, ${hour} UTC.`;
}
