// Which of a new chat's effects plays when (D587): none for most of the year, and one in
// each of a few weeks. The dates are fixed here for now. A person's own pick holds until the calendar
// next moves on to another effect; then the calendar's is back.

/** "none": outside the seasons nothing plays unless the person picked an effect. */
export const SEASONAL_EFFECTS = ["none", "snow", "fireworks"] as const;
export type SeasonalEffect = (typeof SEASONAL_EFFECTS)[number];

/** The day of the month of the fourth Thursday of November (Thanksgiving in the US). */
export function thanksgivingDay(year: number): number {
  const first = new Date(year, 10, 1).getDay();
  return 1 + ((4 - first + 7) % 7) + 21;
}

/**
 * The effect the calendar plays on `date` (the person's local date):
 * fireworks from December 30 to January 12 and in the first week of July; snow from two days
 * after Thanksgiving through December 29; nothing the rest of the year.
 */
export function seasonalEffect(date: Date): SeasonalEffect {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  if ((month === 12 && day >= 30) || (month === 1 && day <= 12)) return "fireworks";
  if (month === 7 && day <= 7) return "fireworks";
  if (month === 12) return "snow";
  if (month === 11 && day >= thanksgivingDay(date.getFullYear()) + 2) return "snow";
  return "none";
}

/**
 * The effect to play: the person's pick while the calendar is where it was when they picked
 * (`pickedDuring`), the calendar's otherwise. A pick with no `pickedDuring` was written into
 * the settings by hand and holds. `known` are the effects there are.
 */
export function effectToPlay(
  choice: unknown,
  pickedDuring: unknown,
  season: string,
  known: readonly string[],
): string {
  const picked = typeof choice === "string" && known.includes(choice) ? choice : null;
  if (!picked) return season;
  return !pickedDuring || pickedDuring === season ? picked : season;
}
