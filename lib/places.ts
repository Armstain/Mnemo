import { isOpenStatus, type MnemoItem, type Place, type PlaceReminder, type PlaceRepeat } from '@/types/mnemo';

// A place is a circle, never narrower than MIN_RADIUS or the fix accuracy it was saved with.
// Set while inside: arriving counts only after leaving first, and vice versa. Pure logic; phone side is lib/geofence.ts.

/** Smaller than this, phones fire late, early, or not at all. */
export const MIN_RADIUS = 150;
export const RADIUS_CHOICES = [150, 300, 500];
const POOR_FIX = 100;
/** iOS watches at most 20 places per app (Android 100); one limit for both. */
export const MAX_WATCHED = 20;

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

type Point = Pick<Place, 'latitude' | 'longitude'>;

export function distance(a: Point, b: Point): number {
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function watchedRadius(place: Pick<Place, 'radius' | 'accuracy'>): number {
  return Math.round(Math.max(place.radius, MIN_RADIUS, place.accuracy));
}

export function formatMeters(m: number): string {
  if (m < 100) return `${Math.max(5, Math.round(m / 5) * 5)} m`;
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;
}

export function overlaps(place: Place, places: Place[]): Place[] {
  return places
    .filter((p) => p.id !== place.id && distance(place, p) < watchedRadius(place) + watchedRadius(p))
    .sort((a, b) => distance(place, a) - distance(place, b));
}

export function overlapText(others: Pick<Place, 'name'>[]): string | null {
  if (others.length === 0) return null;
  const names = others.map((o) => o.name);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Its circle overlaps ${list}. Being at one can count as being at ${others.length === 1 ? 'the other' : 'another'}.`;
}

export function fixText(accuracy: number): string | null {
  return accuracy > POOR_FIX
    ? `Your phone could only tell where you are to within ${formatMeters(accuracy)}, so the circle is that wide. Try again outside or with Wi-Fi on, or drop the pin yourself.`
    : null;
}

export function nameProblem(name: string, places: Place[], id?: string): string | null {
  const n = name.trim().toLowerCase();
  if (!n) return 'Give it a name.';
  if (places.some((p) => p.id !== id && p.name.trim().toLowerCase() === n)) return 'You already have a place with that name.';
  return null;
}

export function circleChanged(a: Place, b: Place): boolean {
  return a.latitude !== b.latitude || a.longitude !== b.longitude || watchedRadius(a) !== watchedRadius(b);
}

export function isArmed(t: Pick<MnemoItem, 'place' | 'status'>): t is Pick<MnemoItem, 'status'> & { place: PlaceReminder } {
  return !!t.place && !t.place.firedAt && isOpenStatus(t.status);
}

export function placeLabel(r: Pick<PlaceReminder, 'on' | 'repeat' | 'days'>, place?: Pick<Place, 'name'>): string {
  const name = place?.name ?? 'a place no longer saved';
  const when = r.on === 'arrive' ? `When you get to ${name}` : `When you leave ${name}`;
  if (!r.repeat) return when;
  if (r.repeat === 'days') return `${when}, on ${formatDays(ringDays(r))}`;
  return `${when}, ${REPEAT_WORDS[r.repeat]}`;
}

const REPEAT_WORDS: Record<Exclude<PlaceRepeat, 'days'>, string> = { always: 'every time', weekdays: 'on weekdays', weekends: 'at weekends' };

/** Most recently set reminders win the MAX_WATCHED slots; the rest are `overflow`. */
export function pickWatched(items: Pick<MnemoItem, 'place' | 'status'>[], places: Place[]): { watched: Place[]; overflow: Set<string> } {
  const lastSet = new Map<string, number>();
  for (const t of items) {
    if (!isArmed(t)) continue;
    // A repeating reminder set long ago but still ringing counts as recent: it keeps its slot.
    const used = Math.max(t.place.setAt, t.place.lastFiredAt ?? 0);
    lastSet.set(t.place.placeId, Math.max(lastSet.get(t.place.placeId) ?? 0, used));
  }
  const wanted = places.filter((p) => lastSet.has(p.id)).sort((a, b) => lastSet.get(b.id)! - lastSet.get(a.id)!);
  return { watched: wanted.slice(0, MAX_WATCHED), overflow: new Set(wanted.slice(MAX_WATCHED).map((p) => p.id)) };
}

/** Android reports "inside" whenever the watch list is set; events this soon after are not arrivals. */
export const SETTLE_MS = 2 * 60 * 1000;

export type PlaceEvent = 'enter' | 'exit';

/** 'inside'/'outside' record where the phone now is so the next crossing counts. */
export function onPlaceEvent(
  r: PlaceReminder,
  event: PlaceEvent,
  now: number,
  watchedSince: number,
): 'fire' | 'outside' | 'inside' | 'ignore' {
  if (r.firedAt) return 'ignore';
  // Only when where the phone was is unknown. Known outside and now inside is
  // an arrival, even just after the list was set (every launch, every change):
  // otherwise opening Mnemo on arriving swallowed the reminder until the next visit.
  const settling = r.insideAtSet === undefined && now - Math.max(watchedSince, r.setAt) < SETTLE_MS;
  if (event === 'enter') {
    if (r.on === 'leave') return r.insideAtSet ? 'ignore' : 'inside';
    if (settling || r.insideAtSet) return 'inside';
    return 'fire';
  }
  if (r.on === 'arrive') return 'outside';
  if (settling || r.insideAtSet === false) return 'outside';
  return 'fire';
}

/** Like a geofence event but from the app's own fix; null unless the circle plainly contains or excludes it. */
export function onFix(r: PlaceReminder, place: Place, here: Point & { accuracy: number }): 'fire' | 'inside' | 'outside' | null {
  if (r.firedAt) return null;
  const d = distance(place, here);
  const radius = watchedRadius(place);
  const inside = d + here.accuracy <= radius;
  const outside = d - here.accuracy > radius;
  if (!inside && !outside) return null;
  if (r.insideAtSet === undefined) return inside ? 'inside' : 'outside';
  if (r.on === 'arrive') return inside ? (r.insideAtSet ? null : 'fire') : r.insideAtSet ? 'outside' : null;
  return outside ? (r.insideAtSet ? 'fire' : null) : r.insideAtSet ? null : 'inside';
}

/** While open, follow the position only this close to an armed place's circle (and stop past FOLLOW_STOP_M). */
export const FOLLOW_START_M = 1000;
export const FOLLOW_STOP_M = 2000;

/**
 * Whether the open app should follow the position: only near a place with a reminder set, so the
 * location dot isn't on the whole time Mnemo is open. Far away, the phone's geofences do the work.
 * `following` adds slack so the watch doesn't flick on and off at the edge.
 */
export function followNearby(
  items: Pick<MnemoItem, 'place' | 'status'>[],
  places: Place[],
  here: Point & { accuracy: number },
  following = false,
): boolean {
  const limit = following ? FOLLOW_STOP_M : FOLLOW_START_M;
  return items.some((t) => {
    if (!isArmed(t)) return false;
    const place = places.find((p) => p.id === t.place.placeId);
    return !!place && distance(place, here) - watchedRadius(place) - here.accuracy <= limit;
  });
}

export function caughtLate(r: PlaceReminder, place: Place, here: Point & { accuracy: number }): boolean {
  return r.insideAtSet !== undefined && onFix(r, place, here) === 'fire';
}

// ─── Repeating ──────────────────────────────────────────────────
// A crossing that would ring (onPlaceEvent / onFix said 'fire') goes through `ringNow`: a one-shot
// always rings; a repeating one only on its days and after an hour on the other side, so a phone
// bouncing at the edge of the circle, or stepping out briefly, rings once. Either way `afterCrossing` notes which side the
// phone is now on, so the next real crossing counts. All of it in the phone's local time.

export const AWAY_MS = 60 * 60 * 1000;

/** Fri–Sat weekends, by time zone (the device region, where the language often says "en-US"). */
const FRI_SAT_ZONES = new Set([
  'Asia/Dhaka', 'Asia/Riyadh', 'Asia/Kuwait', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Muscat', 'Asia/Aden', 'Asia/Amman',
  'Asia/Baghdad', 'Asia/Damascus', 'Asia/Jerusalem', 'Asia/Tel_Aviv', 'Africa/Cairo', 'Africa/Tripoli', 'Africa/Algiers',
  'Africa/Khartoum', 'Indian/Maldives',
]);
const FRI_SAT_REGIONS = new Set(['BD', 'SA', 'KW', 'QA', 'BH', 'OM', 'YE', 'JO', 'IQ', 'SY', 'IL', 'EG', 'LY', 'DZ', 'SD', 'MV']);
const ONE_DAY_WEEKEND: Record<string, number[]> = { 'Asia/Tehran': [5], IR: [5], 'Asia/Kathmandu': [6], NP: [6] };

/** The weekend's days (0 = Sunday), from the time zone, else the locale's region, else Sat–Sun. */
export function weekendDays(timeZone?: string, locale?: string): number[] {
  const region = locale?.match(/[-_]([A-Z]{2})\b/)?.[1];
  if (timeZone && ONE_DAY_WEEKEND[timeZone]) return ONE_DAY_WEEKEND[timeZone];
  if (timeZone && FRI_SAT_ZONES.has(timeZone)) return [5, 6];
  if (region && ONE_DAY_WEEKEND[region]) return ONE_DAY_WEEKEND[region];
  if (region && FRI_SAT_REGIONS.has(region)) return [5, 6];
  return [6, 0];
}

export function phoneWeekend(): number[] {
  try {
    const o = Intl.DateTimeFormat().resolvedOptions();
    return weekendDays(o.timeZone, o.locale);
  } catch {
    return [6, 0];
  }
}

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The week as this phone counts it: from the day after the weekend (Sunday in Bangladesh, Monday in most places). */
export function weekOrder(weekend: number[] = phoneWeekend()): number[] {
  const last = weekend.find((d) => !weekend.includes((d + 1) % 7)) ?? 6;
  return Array.from({ length: 7 }, (_, i) => (last + 1 + i) % 7);
}

/** "Mon–Fri", "Fri", "Sun, Tue, Thu": a run of days as a range, otherwise listed in the phone's week order. */
export function formatDays(days: number[], weekend: number[] = phoneWeekend()): string {
  const set = new Set(days);
  if (set.size === 0) return '';
  if (set.size === 7) return 'every day';
  // A single run (wrapping past Saturday) reads as a range.
  const start = [...set].find((d) => !set.has((d + 6) % 7));
  if (start !== undefined) {
    const run = Array.from({ length: set.size }, (_, i) => (start + i) % 7);
    if (run.every((d) => set.has(d))) {
      return run.length === 1 ? DAY_SHORT[run[0]] : `${DAY_SHORT[run[0]]}–${DAY_SHORT[run[run.length - 1]]}`;
    }
  }
  return weekOrder(weekend).filter((d) => set.has(d)).map((d) => DAY_SHORT[d]).join(', ');
}

/** "Sun–Thu" / "Fri–Sat": the days a choice covers, shown on its chip so a wrong guess is visible. */
export function repeatDays(repeat: 'weekdays' | 'weekends', weekend: number[] = phoneWeekend()): string {
  const days = repeat === 'weekends' ? weekend : [0, 1, 2, 3, 4, 5, 6].filter((d) => !weekend.includes(d));
  return formatDays(days, weekend);
}

/** A 'days' reminder's days, cleaned up (stored JSON may hold anything). None left: every day, never silence. */
export function ringDays(r: Pick<PlaceReminder, 'days'>): number[] {
  const days = [...new Set((r.days ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
  return days.length > 0 ? days : [0, 1, 2, 3, 4, 5, 6];
}

const localDay = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** Why a crossing that would ring stays quiet (for the problem report), or null when it rings. */
export function heldBack(
  r: Pick<PlaceReminder, 'repeat' | 'lastFiredAt' | 'sideAt' | 'days' | 'doneAt'>,
  now: number,
  weekend: number[] = phoneWeekend(),
): 'done today' | 'back within the hour' | 'not one of its days' | null {
  if (!r.repeat) return null;
  // Today's was already marked done (before it rang): the next one is another day.
  const rangToday = r.lastFiredAt !== undefined && localDay(r.lastFiredAt) === localDay(now);
  if (!rangToday && r.doneAt !== undefined && localDay(r.doneAt) === localDay(now)) return 'done today';
  if (r.lastFiredAt !== undefined && now - Math.max(r.lastFiredAt, r.sideAt ?? 0) < AWAY_MS) return 'back within the hour';
  if (r.repeat === 'always') return null;
  if (r.repeat === 'days') return ringDays(r).includes(new Date(now).getDay()) ? null : 'not one of its days';
  const isWeekend = weekend.includes(new Date(now).getDay());
  return (r.repeat === 'weekends' ? isWeekend : !isWeekend) ? null : 'not one of its days';
}

/** Whether a crossing that would ring rings now. */
export function ringNow(r: Pick<PlaceReminder, 'repeat' | 'lastFiredAt' | 'sideAt' | 'days' | 'doneAt'>, now: number, weekend: number[] = phoneWeekend()): boolean {
  return heldBack(r, now, weekend) === null;
}

/**
 * The reminder after a crossing that would ring: rung (`rang`), or held back by `ringNow`. A one-shot
 * that rang is done. A repeating one stays, on the side the phone is now on, so it rings again only
 * after the next real crossing (leave and come back, for "when I get to").
 */
export function afterCrossing(r: PlaceReminder, now: number, rang: boolean, late = false): PlaceReminder {
  const side = { insideAtSet: r.on === 'arrive', sideAt: now };
  if (!rang) return { ...r, ...side };
  if (!r.repeat) return { ...r, firedAt: now, ...(late ? { caughtLate: true } : {}) };
  return { ...r, ...side, lastFiredAt: now, ...(late ? { caughtLate: true } : { caughtLate: undefined }) };
}

// ─── Occurrences ────────────────────────────────────────────────
// A repeating reminder is a definition (place, side, days: kept until the person changes or
// removes it) that rings again only after an hour away. The day's latest ring is its occurrence
// (`lastFiredAt`); marking it done (`doneAt`) completes that occurrence only. A one-shot
// reminder has a single occurrence, the ring that set `firedAt`.

type Occurrence =
  /** Nothing today: it hasn't rung, or its last ring was on an earlier day (a lapsed one is not still due). */
  | { state: 'none' }
  /** Rang today and not marked done. */
  | { state: 'due'; at: number }
  /** Today's is done: it rang and was marked done, or (repeating) was done before it rang. */
  | { state: 'done'; at?: number; doneAt: number };

export function occurrenceOf(r: Pick<PlaceReminder, 'repeat' | 'firedAt' | 'lastFiredAt' | 'doneAt'>, now = Date.now()): Occurrence {
  const ring = r.repeat ? r.lastFiredAt : r.firedAt;
  const at = ring !== undefined && localDay(ring) === localDay(now) ? ring : undefined;
  const doneToday = r.doneAt !== undefined && localDay(r.doneAt) === localDay(now) && (at === undefined || r.doneAt >= at);
  if (doneToday && (at !== undefined || r.repeat)) return { state: 'done', ...(at !== undefined ? { at } : {}), doneAt: r.doneAt! };
  return at !== undefined ? { state: 'due', at } : { state: 'none' };
}

/**
 * Marks today's occurrence done. Only `doneAt` changes: the repeat, the days, the place and the
 * side the phone is on stay exactly as they were, so the next occurrence rings as usual. A
 * repeating one can be done before it rings (did it early: today's ring is skipped, `ringNow`).
 * Null when there is nothing to complete (already done today, or a one-shot that hasn't rung),
 * so a second tap or a replayed notification changes nothing.
 */
export function completeOccurrence(r: PlaceReminder, now: number): PlaceReminder | null {
  const state = occurrenceOf(r, now).state;
  if (state === 'done' || (state === 'none' && !r.repeat)) return null;
  return { ...r, doneAt: now };
}

/** Marks a notification as a place reminder's (lib/geofence.ts), so its buttons act on that reminder only (components/ReminderActions.tsx). */
export const PLACE_NOTIFICATION = 'place';

export function repeatsAtPlace(t: Pick<MnemoItem, 'place' | 'status'>): boolean {
  return isArmed(t) && !!t.place.repeat;
}

const LEAVE = /\b(?:when(?:ever)? i leave|when i'm leaving|before i leave|after i leave|on leaving|leaving|theke ber|ber hole|ber hoye|ber hobar)\b|থেকে বের|বের হলে|বের হয়ে|বের হওয়ার|ছাড়লে|ছেড়ে যাওয়ার/i;
const ARRIVE =
  /\b(?:when(?:ever)? i (?:get|arrive|reach|am|go|'m)|when i'm|when im|once i (?:get|arrive|reach)|as soon as i (?:get|arrive|reach)|next time i'm|remind me (?:[\p{L}']+ ){0,6}?at|gele|gelei|pouchhe|pouche|pouchale|pouchaile)\b|গেলে|গেলেই|পৌঁছে|পৌঁছালে|পৌঁছাইলে/iu;

/** Endings that mean "at / in / to" in Banglish and Bangla ("bazare", "অফিসে", "বাসায়"). */
const AT_ENDINGS = ['', 'e', 'te', 'y', "'s", 's', 'ে', 'তে', 'য়', 'য়', 'র', 'ের'];

const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();

function mentions(text: string, name: string): boolean {
  const n = norm(name);
  if (!n) return false;
  const t = ` ${norm(text)} `;
  return AT_ENDINGS.some((end) => t.includes(` ${n}${end} `));
}

const WEEKDAYS = /\b(?:weekdays?|workdays?|work days?|week days?)\b|কর্মদিবসে|সপ্তাহের দিনগুলোতে/i;
const WEEKENDS = /\b(?:weekends?|week ends?|on my days? off|chhutir dine)\b|ছুটির দিনে|সাপ্তাহিক ছুটিতে/i;
const EVERY_TIME =
  /\b(?:every ?time|each time|whenever|always|every day|everyday|daily|protidin|protibar|proti bar|roj)\b|প্রতিদিন|প্রতিবার|রোজ|যখনই/i;

// Day names, English, Banglish and Bangla (0 = Sunday). A day counts as "every" only when said so:
// "every Monday", "on Mondays", "প্রতি সোমবার", "proti sombar". A bare "on Monday" is one Monday.
const DAY_NAMES: [number, RegExp][] = [
  [0, /sunday|robibar|robbar|rabibar|রবিবার|রোববার/],
  [1, /monday|sombar|shombar|somobar|সোমবার/],
  [2, /tuesday|mongolbar|mangalbar|মঙ্গলবার/],
  [3, /wednesday|budhbar|budhbaar|বুধবার/],
  [4, /thursday|brihospotibar|brihaspatibar|bishudbar|বৃহস্পতিবার/],
  [5, /friday|shukrobar|sukrobar|শুক্রবার/],
  [6, /saturday|shonibar|sanibar|শনিবার/],
];
const DAY_WORD = new RegExp(`(every\\s+|proti\\s+|প্রতি\\s*)?(${DAY_NAMES.map(([, r]) => r.source).join('|')})(s)?`, 'giu');

/** The days named, when at least one is said to repeat ("every Monday and Thursday"). */
export function readPlaceDays(text: string): number[] | undefined {
  const found: { day: number; every: boolean }[] = [];
  for (const m of text.toLowerCase().matchAll(DAY_WORD)) {
    const day = DAY_NAMES.find(([, r]) => r.test(m[2]))?.[0];
    if (day !== undefined) found.push({ day, every: !!m[1] || !!m[3] });
  }
  if (!found.some((f) => f.every)) return undefined;
  return [...new Set(found.map((f) => f.day))].sort((a, b) => a - b);
}

/** "every weekday when I get to the office": how a place reminder repeats, or undefined (once). */
function readPlaceSchedule(text: string): Pick<PlaceReminder, 'repeat' | 'days'> | undefined {
  const days = readPlaceDays(text);
  if (days) return days.length === 7 ? { repeat: 'always' } : { repeat: 'days', days };
  if (WEEKDAYS.test(text)) return { repeat: 'weekdays' };
  if (WEEKENDS.test(text)) return { repeat: 'weekends' };
  if (EVERY_TIME.test(text)) return { repeat: 'always' };
  return undefined;
}

export function readPlaceRepeat(text: string): PlaceRepeat | undefined {
  return readPlaceSchedule(text)?.repeat;
}

/** Undefined when the note names no saved place, names two, or doesn't say when. */
export function readPlaceReminder(text: string, places: Place[]): Pick<PlaceReminder, 'placeId' | 'on' | 'repeat' | 'days'> | undefined {
  if (!text.trim() || places.length === 0) return undefined;
  const leave = LEAVE.test(text);
  if (!leave && !ARRIVE.test(text)) return undefined;
  const hits = places.filter((p) => mentions(text, p.name));
  // "Office canteen" also mentions "Office": the longer name is the one meant.
  const meant = hits.filter((p) => !hits.some((q) => q !== p && norm(q.name).includes(norm(p.name))));
  if (meant.length !== 1) return undefined;
  return { placeId: meant[0].id, on: leave ? 'leave' : 'arrive', ...readPlaceSchedule(text) };
}

// ─── Routines on Home ───────────────────────────────────────────
// A repeating place reminder is a routine, not a task that can stall: it waits for the place.
// Home lists it under "At places" and lifts it to the top card only on a day it rang and
// isn't done yet; nudges and the weekly review leave it alone.

/** Whether a reminder could ring on this local day (its days, its weekdays or weekends). */
export function ringsOnDay(r: Pick<PlaceReminder, 'repeat' | 'days'>, day: number, weekend: number[] = phoneWeekend()): boolean {
  if (!r.repeat || r.repeat === 'always') return true;
  if (r.repeat === 'days') return ringDays(r).includes(day);
  const isWeekend = weekend.includes(day);
  return r.repeat === 'weekends' ? isWeekend : !isWeekend;
}

export type RoutineState =
  /** Rang today and not marked done: Home's top card. */
  | { state: 'rang'; at: number }
  /** Today's is done (rang and marked, or marked before it rang). */
  | { state: 'done'; at?: number; doneAt: number; next: number }
  /** Waiting for the place; `next` is how many days until a day it can ring (0 = today). */
  | { state: 'waiting'; next: number };

const dayAfter = (now: number, n: number) => {
  const d = new Date(now);
  d.setDate(d.getDate() + n);
  return d.getDay();
};

/** The next day it can ring, from `from` days ahead (0 = today), within a week. */
function nextRingDay(r: Pick<PlaceReminder, 'repeat' | 'days'>, now: number, from: number, weekend: number[]): number {
  for (let n = from; n < from + 7; n++) if (ringsOnDay(r, dayAfter(now, n), weekend)) return n;
  return from;
}

/** Where a routine stands today, for Home. */
export function routineState(r: PlaceReminder, now = Date.now(), weekend: number[] = phoneWeekend()): RoutineState {
  const o = occurrenceOf(r, now);
  if (o.state === 'due') return { state: 'rang', at: o.at };
  if (o.state === 'done') return { ...o, next: nextRingDay(r, now, 1, weekend) };
  return { state: 'waiting', next: nextRingDay(r, now, 0, weekend) };
}

/** "Today", "Tomorrow", "Fri": when a routine can next ring. */
export function routineWhen(next: number, now = Date.now()): string {
  if (next === 0) return 'Today';
  if (next === 1) return 'Tomorrow';
  return DAY_SHORT[dayAfter(now, next)];
}
