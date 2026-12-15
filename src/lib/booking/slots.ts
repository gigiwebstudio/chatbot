import type { BookingConfig, BookingService } from "./config";
import type { ClinicSchedule } from "./schedule";
import { addDays, dateInZone, weekdayIndex, zonedToUtc } from "./tz";

export interface Busy {
  start: Date;
  end: Date;
}

export interface SlotDay {
  date: string; // YYYY-MM-DD in the clinic's timezone
  slots: string[]; // ISO UTC start times
}

export function windowFor(cfg: BookingConfig, now = new Date()): { from: Date; to: Date } {
  const today = dateInZone(now, cfg.timezone);
  return {
    from: zonedToUtc(today, "00:00", cfg.timezone),
    to: zonedToUtc(addDays(today, cfg.maxDaysAhead + 1), "00:00", cfg.timezone),
  };
}

export function overlapsBusy(start: Date, end: Date, busy: Busy[], bufferMinutes: number): boolean {
  const buf = bufferMinutes * 60_000;
  return busy.some((b) => start.getTime() - buf < b.end.getTime() && end.getTime() + buf > b.start.getTime());
}

// Opening hours (every range of the day) minus closures, blocked times and
// Google busy time, honouring lead time, buffer and the service's own
// duration. The buffer keeps space around other appointments only; a blocked
// time is avoided exactly. Pure function (no I/O) so it's easy to test.
export function computeSlots(
  cfg: BookingConfig,
  schedule: ClinicSchedule,
  service: BookingService,
  busy: Busy[],
  now = new Date()
): SlotDay[] {
  const earliest = now.getTime() + cfg.leadHours * 3_600_000;
  const today = dateInZone(now, cfg.timezone);
  const step = cfg.slotStepMinutes * 60_000;
  const dur = service.minutes * 60_000;
  const days: SlotDay[] = [];
  const closed = new Set(schedule.closures);
  const blocks: Busy[] = schedule.timeBlocks.map((b) => ({
    start: zonedToUtc(b.date, b.startsAt, cfg.timezone),
    end: zonedToUtc(b.date, b.endsAt, cfg.timezone),
  }));

  for (let i = 0; i <= cfg.maxDaysAhead; i++) {
    const date = addDays(today, i);
    if (closed.has(date)) continue;
    const weekday = weekdayIndex(date);
    const ranges = schedule.hours
      .filter((h) => h.weekday === weekday)
      .sort((a, b) => a.opensAt.localeCompare(b.opensAt));
    const slots: string[] = [];
    for (const range of ranges) {
      const open = zonedToUtc(date, range.opensAt, cfg.timezone).getTime();
      const close = zonedToUtc(date, range.closesAt, cfg.timezone).getTime();
      for (let t = open; t + dur <= close; t += step) {
        if (t < earliest) continue;
        const start = new Date(t);
        const end = new Date(t + dur);
        if (overlapsBusy(start, end, blocks, 0)) continue;
        if (overlapsBusy(start, end, busy, cfg.bufferMinutes)) continue;
        slots.push(start.toISOString());
      }
    }
    if (slots.length > 0) days.push({ date, slots });
  }
  return days;
}
