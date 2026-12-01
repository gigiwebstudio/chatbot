import { WEEKDAYS, type BookingConfig, type BookingService } from "./config";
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

// Opening hours minus Google busy time, honouring lead time, buffer and the
// service's own duration. Pure function (no I/O) so it's easy to test.
export function computeSlots(
  cfg: BookingConfig,
  service: BookingService,
  busy: Busy[],
  now = new Date()
): SlotDay[] {
  const earliest = now.getTime() + cfg.leadHours * 3_600_000;
  const today = dateInZone(now, cfg.timezone);
  const step = cfg.slotStepMinutes * 60_000;
  const dur = service.minutes * 60_000;
  const days: SlotDay[] = [];

  for (let i = 0; i <= cfg.maxDaysAhead; i++) {
    const date = addDays(today, i);
    const hours = cfg.hours[WEEKDAYS[weekdayIndex(date)]];
    if (!hours) continue;
    const open = zonedToUtc(date, hours[0], cfg.timezone).getTime();
    const close = zonedToUtc(date, hours[1], cfg.timezone).getTime();
    const slots: string[] = [];
    for (let t = open; t + dur <= close; t += step) {
      if (t < earliest) continue;
      if (overlapsBusy(new Date(t), new Date(t + dur), busy, cfg.bufferMinutes)) continue;
      slots.push(new Date(t).toISOString());
    }
    if (slots.length > 0) days.push({ date, slots });
  }
  return days;
}
