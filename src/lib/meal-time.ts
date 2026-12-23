/** The meal that suits a moment, in Indian Standard Time (UTC+5:30, no daylight saving). */
export function mealTime(now: Date): { clock: string; meal: string } {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const h = ist.getUTCHours(), m = ist.getUTCMinutes();
  const clock = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  const mins = h * 60 + m;
  const meal = mins >= 5 * 60 && mins < 11 * 60 ? "breakfast time"
    : mins >= 11 * 60 && mins < 15 * 60 + 30 ? "lunch time"
    : mins >= 15 * 60 + 30 && mins < 19 * 60 ? "evening snack time"
    : mins >= 19 * 60 && mins < 23 * 60 ? "dinner time"
    : "late night";
  return { clock, meal };
}

/** The hour (0 to 23) in India. Used instead of the machine's own clock so the server (UTC) and the browser (IST) always agree. */
export function istHour(now: Date): number {
  return new Date(now.getTime() + 330 * 60_000).getUTCHours();
}
