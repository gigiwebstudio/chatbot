// Unit tests for opening schedule + slot computation (no network, no DB).
//   npm run test:schedule
import { test } from "node:test";
import assert from "node:assert/strict";
import type { BookingConfig, BookingService } from "../src/lib/booking/config";
import {
  fillSchedulePlaceholders,
  formatUpcomingClosures,
  formatWeeklyHours,
  parseSchedulePayload,
  scheduleFromConfigHours,
  type ClinicSchedule,
} from "../src/lib/booking/schedule";
import { computeSlots } from "../src/lib/booking/slots";
import { busyCalendarIds, serviceCalendarId } from "../src/lib/booking/service";

const TZ = "America/Vancouver";
const cfg: BookingConfig = {
  provider: "google_calendar",
  timezone: TZ,
  slotStepMinutes: 30,
  bufferMinutes: 10,
  leadHours: 0,
  maxDaysAhead: 0,
  services: [],
};
const visit: BookingService = { id: "v", kind: "visit", label: { en: "Visit" }, minutes: 60 };
// Monday 2026-12-21, 06:00 local: before opening, so lead time filters nothing.
const NOW = new Date("2026-12-21T06:00:00-08:00");
const local = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    new Date(iso)
  );

const yingma: ClinicSchedule = {
  hours: [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opensAt: "09:30", closesAt: "17:30" })).concat([
    { weekday: 0, opensAt: "10:00", closesAt: "17:00" },
  ]),
  closures: [],
  timeBlocks: [],
};

test("one range: 60-min visits every 30 min until close", () => {
  const [day] = computeSlots(cfg, yingma, visit, [], NOW);
  assert.equal(day.date, "2026-12-21");
  assert.equal(local(day.slots[0]), "09:30");
  assert.equal(local(day.slots.at(-1)!), "16:30");
  assert.equal(day.slots.length, 15);
});

test("split day: two ranges, no slot crosses the break", () => {
  const split: ClinicSchedule = {
    ...yingma,
    hours: [
      { weekday: 1, opensAt: "13:00", closesAt: "15:00" },
      { weekday: 1, opensAt: "09:00", closesAt: "11:00" },
    ],
  };
  const [day] = computeSlots(cfg, split, visit, [], NOW);
  assert.deepEqual(day.slots.map(local), ["09:00", "09:30", "10:00", "13:00", "13:30", "14:00"]);
});

test("closure removes the whole day", () => {
  assert.deepEqual(computeSlots(cfg, { ...yingma, closures: ["2026-12-21"] }, visit, [], NOW), []);
});

test("time block removes overlapping slots exactly (no buffer)", () => {
  const blocked = { ...yingma, timeBlocks: [{ date: "2026-12-21", startsAt: "14:00", endsAt: "16:00" }] };
  const slots = computeSlots(cfg, blocked, visit, [], NOW)[0].slots.map(local);
  // 13:00-14:00 touches the block's start: still offered. 16:00-17:00 too.
  assert.ok(slots.includes("13:00"));
  assert.ok(!slots.includes("13:30"));
  assert.ok(!slots.includes("15:30"));
  assert.ok(slots.includes("16:00"));
});

test("Google busy keeps the buffer", () => {
  const busy = [{ start: new Date("2026-12-21T11:00:00-08:00"), end: new Date("2026-12-21T12:00:00-08:00") }];
  const slots = computeSlots(cfg, yingma, visit, busy, NOW)[0].slots.map(local);
  assert.ok(!slots.includes("10:00")); // ends 11:00, inside the 10-min buffer
  assert.ok(!slots.includes("12:00")); // starts right at the end, inside the buffer
  assert.ok(slots.includes("12:30"));
});

test("legacy config hours still work", () => {
  const s = scheduleFromConfigHours({ hours: { mon: ["09:00", "10:00"] } });
  assert.deepEqual(s.hours, [{ weekday: 1, opensAt: "09:00", closesAt: "10:00" }]);
  assert.equal(computeSlots(cfg, s, visit, [], NOW)[0].slots.length, 1);
});

test("payload parser drops malformed entries and rejects junk", () => {
  const s = parseSchedulePayload({
    hours: [{ weekday: 1, opensAt: "09:30", closesAt: "17:30" }, { weekday: 9, opensAt: "x", closesAt: "y" }],
    closures: ["2026-12-25", "nope"],
    timeBlocks: [{ date: "2026-12-22", startsAt: "16:00", endsAt: "14:00" }],
    extra: "ignored",
  });
  assert.equal(s.hours.length, 1);
  assert.deepEqual(s.closures, ["2026-12-25"]);
  assert.deepEqual(s.timeBlocks, []);
  assert.throws(() => parseSchedulePayload({ error: "Unauthorized" }));
});

test("hours wording, EN and zh", () => {
  assert.equal(
    formatWeeklyHours(yingma, "en"),
    "Monday to Saturday, 9:30am to 5:30pm; and Sunday, 10:00am to 5:00pm"
  );
  assert.equal(formatWeeklyHours(yingma, "zh"), "周一至周六 9:30–17:30,周日 10:00–17:00");
  const noWed = { ...yingma, hours: yingma.hours.filter((h) => h.weekday !== 3) };
  assert.match(formatWeeklyHours(noWed, "en"), /Wednesday, closed/);
});

test("closures wording groups consecutive days and ignores far/past ones", () => {
  const s = { ...yingma, closures: ["2026-12-25", "2026-12-31", "2027-01-01", "2027-01-02", "2026-12-01", "2027-06-01"] };
  assert.equal(
    formatUpcomingClosures(s, "2026-12-15", "en"),
    " The clinic is closed on December 25 and December 31 to January 2."
  );
  assert.equal(formatUpcomingClosures(s, "2026-12-15", "zh"), "近期休息日:12月25日、12月31日至1月2日。");
  assert.equal(formatUpcomingClosures(yingma, "2026-12-15", "en"), "");
});

test("placeholders filled from the schedule, with a fallback", () => {
  const doc = "Open {{OPENING_HOURS}}.{{UPCOMING_CLOSURES}}";
  assert.equal(
    fillSchedulePlaceholders(doc, "en", { ...yingma, closures: ["2026-12-25"] }, "2026-12-15"),
    "Open Monday to Saturday, 9:30am to 5:30pm; and Sunday, 10:00am to 5:00pm. The clinic is closed on December 25."
  );
  assert.match(fillSchedulePlaceholders(doc, "en", null, "2026-12-15"), /call the clinic/);
  assert.equal(fillSchedulePlaceholders("no placeholders", "en", null, "2026-12-15"), "no placeholders");
});

// ---------- per-practitioner calendars (YING MA, 2026-12-16) ----------
// Each service's Google busy time comes only from its own calendar (plus any
// block calendars). Simulated freeBusy: busy intervals per calendar id.
const HUA_CAL = "hua-calendar@group.calendar.google.com";
const conn = { calendarId: "primary" };
const maVisit: BookingService = { ...visit, id: "visit-sciatica", calendarId: "primary", practitioner: "Dr. Ying Ma" };
const huaConsult: BookingService = {
  id: "consultation-herbal",
  kind: "visit",
  label: { en: "In-person consultation - herbal medicine" },
  minutes: 30,
  calendarId: HUA_CAL,
  practitioner: "Dr. Chunxuan Hua",
};
const busyFor = (cal: Record<string, { start: Date; end: Date }[]>, ids: string[]) => ids.flatMap((id) => cal[id] ?? []);
const at = (hhmm: string) => new Date(`2026-12-21T${hhmm}:00-08:00`);

test("service calendar: own calendarId, else the connected calendar", () => {
  assert.equal(serviceCalendarId(conn, huaConsult), HUA_CAL);
  assert.equal(serviceCalendarId(conn, visit), "primary");
  assert.equal(serviceCalendarId({ calendarId: "clinic@example.com" }, { ...visit, calendarId: "  " }), "clinic@example.com");
});

test("busy calendars: the service's own plus block calendars, never the other practitioner's", () => {
  const withBlocks = { ...cfg, blockCalendarIds: ["timeoff@group.calendar.google.com"] };
  assert.deepEqual(busyCalendarIds(withBlocks, conn, huaConsult), [HUA_CAL, "timeoff@group.calendar.google.com"]);
  assert.deepEqual(busyCalendarIds(cfg, conn, maVisit), ["primary"]);
  assert.ok(!busyCalendarIds(cfg, conn, maVisit).includes(HUA_CAL));
});

test("same slot bookable for Ma and Hua", () => {
  const cals = { primary: [], [HUA_CAL]: [] };
  const ma = computeSlots(cfg, yingma, maVisit, busyFor(cals, busyCalendarIds(cfg, conn, maVisit)), NOW)[0].slots;
  const hua = computeSlots(cfg, yingma, huaConsult, busyFor(cals, busyCalendarIds(cfg, conn, huaConsult)), NOW)[0].slots;
  const tenAm = at("10:00").toISOString();
  assert.ok(ma.includes(tenAm) && hua.includes(tenAm));
});

test("Ma busy doesn't block Hua (and vice versa)", () => {
  const cals = {
    primary: [{ start: at("10:00"), end: at("11:00") }], // Dr. Ma has a patient 10-11
    [HUA_CAL]: [{ start: at("14:00"), end: at("14:30") }], // Dr. Hua 14:00-14:30
  };
  const ma = computeSlots(cfg, yingma, maVisit, busyFor(cals, busyCalendarIds(cfg, conn, maVisit)), NOW)[0].slots.map(local);
  const hua = computeSlots(cfg, yingma, huaConsult, busyFor(cals, busyCalendarIds(cfg, conn, huaConsult)), NOW)[0].slots.map(local);
  assert.ok(!ma.includes("10:00"));
  assert.ok(hua.includes("10:00") && hua.includes("10:30"));
  assert.ok(!hua.includes("14:00"));
  assert.ok(ma.includes("14:00")); // Hua's 14:00 doesn't touch Ma
});

test("schedule closures and blocked times still apply to every practitioner", () => {
  const blocked = { ...yingma, timeBlocks: [{ date: "2026-12-21", startsAt: "12:00", endsAt: "13:00" }] };
  for (const s of [maVisit, huaConsult]) {
    const slots = computeSlots(cfg, blocked, s, [], NOW)[0].slots.map(local);
    assert.ok(!slots.includes("12:00"), s.id);
    assert.deepEqual(computeSlots(cfg, { ...yingma, closures: ["2026-12-21"] }, s, [], NOW), []);
  }
});

test("fallback without calendarId: busy time of the connected calendar blocks the service", () => {
  const cals = { primary: [{ start: at("10:00"), end: at("11:00") }] };
  const slots = computeSlots(cfg, yingma, visit, busyFor(cals, busyCalendarIds(cfg, conn, visit)), NOW)[0].slots.map(local);
  assert.ok(!slots.includes("10:00"));
  assert.ok(slots.includes("11:30"));
});
