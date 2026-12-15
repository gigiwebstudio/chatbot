import { WEEKDAYS, type BookingConfig, type Lang } from "./config";

// A clinic's opening schedule: weekly hours (several ranges per day allowed),
// whole-day closures and part-day blocks. Either read live from the agency's
// order platform (its "Hours & closures" tab is the one place clinic staff
// edit it - docs/yingma-tenant.md) or, for other tenants, built from the
// static `booking.hours` in the clinic's config.

export interface ScheduleRange {
  weekday: number; // 0 = Sunday .. 6 = Saturday, clinic-local
  opensAt: string; // "HH:mm"
  closesAt: string;
}

export interface ClinicSchedule {
  hours: ScheduleRange[];
  closures: string[]; // "YYYY-MM-DD", whole day closed
  timeBlocks: { date: string; startsAt: string; endsAt: string }[];
}

export interface OrderPlatformScheduleRef {
  source: "order_platform";
  tenant: string; // order-platform tenant slug
  locationId: string; // its pickup location uuid
}

export class ScheduleUnavailableError extends Error {}

export function scheduleFromConfigHours(cfg: Pick<BookingConfig, "hours">): ClinicSchedule {
  const hours: ScheduleRange[] = [];
  WEEKDAYS.forEach((day, weekday) => {
    const h = cfg.hours?.[day];
    if (h) hours.push({ weekday, opensAt: h[0], closesAt: h[1] });
  });
  return { hours, closures: [], timeBlocks: [] };
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Untrusted JSON from another service: keep only well-formed entries.
export function parseSchedulePayload(raw: unknown): ClinicSchedule {
  const o = raw as Partial<Record<"hours" | "closures" | "timeBlocks", unknown>> | null;
  if (!o || !Array.isArray(o.hours) || !Array.isArray(o.closures) || !Array.isArray(o.timeBlocks)) {
    throw new ScheduleUnavailableError("Malformed schedule payload");
  }
  const hours = (o.hours as ScheduleRange[]).filter(
    (h) =>
      Number.isInteger(h?.weekday) &&
      h.weekday >= 0 &&
      h.weekday <= 6 &&
      CLOCK.test(h.opensAt) &&
      CLOCK.test(h.closesAt) &&
      h.opensAt < h.closesAt
  );
  const closures = (o.closures as string[]).filter((d) => typeof d === "string" && DATE.test(d));
  const timeBlocks = (o.timeBlocks as ClinicSchedule["timeBlocks"]).filter(
    (b) => DATE.test(b?.date) && CLOCK.test(b.startsAt) && CLOCK.test(b.endsAt) && b.startsAt < b.endsAt
  );
  return {
    hours: hours.map(({ weekday, opensAt, closesAt }) => ({ weekday, opensAt, closesAt })),
    closures,
    timeBlocks: timeBlocks.map(({ date, startsAt, endsAt }) => ({ date, startsAt, endsAt })),
  };
}

// Short in-memory cache per server instance: staff edits show up within a
// minute, and a burst of slot/booking/chat requests costs one fetch.
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: ClinicSchedule }>();

async function fetchOrderPlatformSchedule(ref: OrderPlatformScheduleRef, days: number): Promise<ClinicSchedule> {
  const base = process.env.ORDER_PLATFORM_URL;
  const token = process.env.ORDER_PLATFORM_SCHEDULE_TOKEN;
  if (!base || !token) throw new ScheduleUnavailableError("ORDER_PLATFORM_URL / ORDER_PLATFORM_SCHEDULE_TOKEN not set");
  const key = `${ref.tenant}|${ref.locationId}|${days}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const url = new URL("/api/schedule", base);
  url.searchParams.set("tenant", ref.tenant);
  url.searchParams.set("locationId", ref.locationId);
  url.searchParams.set("days", String(days));
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
  } catch (err) {
    throw new ScheduleUnavailableError(`Schedule fetch failed: ${err instanceof Error ? err.message : err}`);
  }
  if (!res.ok) throw new ScheduleUnavailableError(`Schedule fetch failed: HTTP ${res.status}`);
  const value = parseSchedulePayload(await res.json());
  cache.set(key, { at: Date.now(), value });
  return value;
}

// Throws ScheduleUnavailableError when the live schedule can't be read; the
// booking endpoints then offer no times (fail closed, "call the clinic").
export async function loadSchedule(cfg: BookingConfig): Promise<ClinicSchedule> {
  if (cfg.schedule?.source === "order_platform") {
    return fetchOrderPlatformSchedule(cfg.schedule, cfg.maxDaysAhead + 1);
  }
  return scheduleFromConfigHours(cfg);
}

// --- Patient-facing wording (chat answers) ---

const DAY_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

function clockEn(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")}${suffix}`;
}

function clockZh(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h}:${String(m).padStart(2, "0")}`;
}

// "Monday to Saturday, 9:30am to 5:30pm, and Sunday, 10:00am to 5:00pm" /
// "周一至周六 9:30–17:30,周日 10:00–17:00". Consecutive days with the same
// hours are grouped; days without hours are listed as closed.
export function formatWeeklyHours(schedule: ClinicSchedule, lang: Lang): string {
  const zh = lang === "zh";
  const dayHours = (weekday: number) =>
    schedule.hours
      .filter((h) => h.weekday === weekday)
      .sort((a, b) => a.opensAt.localeCompare(b.opensAt))
      .map((h) => (zh ? `${clockZh(h.opensAt)}–${clockZh(h.closesAt)}` : `${clockEn(h.opensAt)} to ${clockEn(h.closesAt)}`))
      .join(zh ? "、" : " and ");

  const groups: { first: number; last: number; text: string }[] = [];
  for (const weekday of WEEK_ORDER) {
    const text = dayHours(weekday) || (zh ? "休息" : "closed");
    const last = groups.at(-1);
    if (last && last.text === text) last.last = weekday;
    else groups.push({ first: weekday, last: weekday, text });
  }
  if (zh) {
    return groups
      .map((g) => `${g.first === g.last ? DAY_ZH[g.first] : `${DAY_ZH[g.first]}至${DAY_ZH[g.last]}`} ${g.text}`)
      .join(",");
  }
  const parts = groups.map(
    (g) => `${g.first === g.last ? DAY_EN[g.first] : `${DAY_EN[g.first]} to ${DAY_EN[g.last]}`}, ${g.text}`
  );
  return parts.length > 1 ? `${parts.slice(0, -1).join("; ")}; and ${parts.at(-1)}` : parts[0] ?? "";
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// Consecutive closed days -> ranges.
function closureRanges(closures: string[], from: string, to: string): { from: string; to: string }[] {
  const ranges: { from: string; to: string }[] = [];
  for (const date of [...new Set(closures)].sort()) {
    if (date < from || date > to) continue;
    const last = ranges.at(-1);
    if (last && addDays(last.to, 1) === date) last.to = date;
    else ranges.push({ from: date, to: date });
  }
  return ranges;
}

function dateLabel(date: string, lang: Lang): string {
  const [y, m, d] = date.split("-").map(Number);
  if (lang === "zh") return `${m}月${d}日`;
  return new Intl.DateTimeFormat("en-CA", { month: "long", day: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, d))
  );
}

// " The clinic is closed on December 25, and December 31 to January 2." or ""
// when nothing is closed in the next `withinDays` days.
export function formatUpcomingClosures(schedule: ClinicSchedule, today: string, lang: Lang, withinDays = 60): string {
  const ranges = closureRanges(schedule.closures, today, addDays(today, withinDays));
  if (ranges.length === 0) return "";
  const zh = lang === "zh";
  const items = ranges.map((r) =>
    r.from === r.to
      ? dateLabel(r.from, lang)
      : zh
        ? `${dateLabel(r.from, lang)}至${dateLabel(r.to, lang)}`
        : `${dateLabel(r.from, lang)} to ${dateLabel(r.to, lang)}`
  );
  if (zh) return `近期休息日:${items.join("、")}。`;
  const list = items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0];
  return ` The clinic is closed on ${list}.`;
}

// --- Knowledge-base placeholders ---
// Documents say "{{OPENING_HOURS}}" / "{{UPCOMING_CLOSURES}}" instead of
// hard-coded hours, so answers always quote the live schedule. Filled per
// document language (metadata.lang "zh" = Chinese wording). Without a
// schedule (fetch failed), hours point to the clinic and closures say nothing.
export const SCHEDULE_PLACEHOLDER_RE = /\{\{(OPENING_HOURS|UPCOMING_CLOSURES)\}\}/;

const HOURS_FALLBACK: Record<"en" | "zh", string> = {
  en: "during the clinic's regular hours (please call the clinic to confirm the current hours)",
  zh: "营业时间(请致电诊所确认目前的营业时间)",
};

export function fillSchedulePlaceholders(
  content: string,
  docLang: "en" | "zh",
  schedule: ClinicSchedule | null,
  today: string
): string {
  if (!SCHEDULE_PLACEHOLDER_RE.test(content)) return content;
  const hours = schedule && schedule.hours.length > 0 ? formatWeeklyHours(schedule, docLang) : HOURS_FALLBACK[docLang];
  const closures = schedule ? formatUpcomingClosures(schedule, today, docLang) : "";
  return content.replaceAll("{{OPENING_HOURS}}", hours).replaceAll("{{UPCOMING_CLOSURES}}", closures);
}
