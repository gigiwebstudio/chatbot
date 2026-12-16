"use client";

import { useEffect, useRef, useState } from "react";

// In-chat booking flow for tenants with booking.provider = "google_calendar":
// service -> day -> time -> contact details -> done. Patient details are sent
// only to /api/booking (which puts them on the clinic's calendar event) and
// are never kept in chat history or analytics.

type Lang = "en" | "zh" | "ko";

export interface BookingServiceInfo {
  id: string;
  kind: "online" | "visit";
  label: { en: string; zh?: string; ko?: string };
  minutes: number;
}

export interface BookingInfo {
  timezone: string;
  turnstileSiteKey: string | null;
  services: BookingServiceInfo[];
}

interface Props {
  clinicId: string;
  info: BookingInfo;
  lang: Lang;
  initialKind?: "online" | "visit";
  // Narrows the first service list to ids starting with this (e.g.
  // "consultation" -> in-person consultation: treatment vs herbal). Back
  // from that list shows the full choice.
  initialServicePrefix?: string;
  sessionId: string;
  onBack: () => void;
  onDone: (summary: string) => void;
  phone?: string | null;
}

const T: Record<Lang, Record<string, string>> = {
  en: {
    back: "Back",
    chooseKind: "What would you like to book?",
    online: "Free online consultation",
    onlineSub: "Video call",
    visit: "Visit at the clinic",
    visitSub: "In person",
    chooseService: "What is the visit for?",
    chooseConsultation: "What would you like to talk about?",
    chooseTime: "Pick a time",
    chooseDate: "Pick a day",
    change: "Change",
    morning: "Morning",
    afternoon: "Afternoon",
    prevMonth: "Previous month",
    nextMonth: "Next month",
    loading: "Checking availability…",
    noSlots: "No times are available online right now. Please call the clinic.",
    times: "Times shown in clinic time",
    details: "Your details",
    name: "Full name",
    phone: "Phone number",
    email: "Email",
    note: "Note for the clinic (optional)",
    privacy:
      "Your details go only to the clinic's calendar. Please don't write symptoms or medical history here.",
    confirm: "Confirm booking",
    saving: "Booking…",
    taken: "That time was just taken - please pick another.",
    failed: "We couldn't complete the booking. Please call the clinic.",
    invalid: "Please fill in your name, a valid phone number and email.",
    doneTitle: "You're booked!",
    doneBody: "A confirmation was sent to your email.",
    doneOnline: "Your video call link is in that email.",
    close: "Back to chat",
    minutes: "min",
  },
  zh: {
    back: "返回",
    chooseKind: "请问想预约什么?",
    online: "免费线上问诊",
    onlineSub: "视频问诊",
    visit: "到诊所就诊",
    visitSub: "现场就诊",
    chooseService: "请问就诊项目是?",
    chooseConsultation: "请问想咨询哪方面?",
    chooseTime: "请选择时间",
    chooseDate: "请选择日期",
    change: "更改",
    morning: "上午",
    afternoon: "下午",
    prevMonth: "上个月",
    nextMonth: "下个月",
    loading: "正在查询可预约时间…",
    noSlots: "目前没有可在线预约的时间,请致电诊所。",
    times: "时间为诊所当地时间",
    details: "您的信息",
    name: "姓名",
    phone: "电话",
    email: "电子邮件",
    note: "给诊所的备注(选填)",
    privacy: "您的信息只会进入诊所的日历。请不要在此填写症状或病史。",
    confirm: "确认预约",
    saving: "预约中…",
    taken: "该时间刚刚被预约,请选择其他时间。",
    failed: "预约未能完成,请致电诊所。",
    invalid: "请填写姓名、有效的电话和电子邮件。",
    doneTitle: "预约成功!",
    doneBody: "确认邮件已发送到您的邮箱。",
    doneOnline: "视频问诊链接在该邮件中。",
    close: "返回聊天",
    minutes: "分钟",
  },
  ko: {
    back: "뒤로",
    chooseKind: "무엇을 예약하시겠어요?",
    online: "무료 온라인 상담",
    onlineSub: "화상 상담",
    visit: "클리닉 방문",
    visitSub: "직접 방문",
    chooseService: "어떤 진료로 방문하시나요?",
    chooseConsultation: "어떤 상담을 원하시나요?",
    chooseTime: "시간을 선택하세요",
    chooseDate: "날짜를 선택하세요",
    change: "변경",
    morning: "오전",
    afternoon: "오후",
    prevMonth: "이전 달",
    nextMonth: "다음 달",
    loading: "예약 가능 시간을 확인하는 중…",
    noSlots: "지금은 온라인으로 예약 가능한 시간이 없습니다. 클리닉에 전화해 주세요.",
    times: "클리닉 현지 시간 기준",
    details: "예약자 정보",
    name: "이름",
    phone: "전화번호",
    email: "이메일",
    note: "클리닉에 전할 메모 (선택)",
    privacy: "입력하신 정보는 클리닉 캘린더에만 전달됩니다. 증상이나 병력은 적지 말아 주세요.",
    confirm: "예약 확정",
    saving: "예약 중…",
    taken: "방금 다른 예약이 잡혔어요. 다른 시간을 선택해 주세요.",
    failed: "예약을 완료하지 못했습니다. 클리닉에 전화해 주세요.",
    invalid: "이름, 올바른 전화번호와 이메일을 입력해 주세요.",
    doneTitle: "예약되었습니다!",
    doneBody: "확인 메일이 발송되었습니다.",
    doneOnline: "화상 상담 링크는 그 메일에 있습니다.",
    close: "채팅으로 돌아가기",
    minutes: "분",
  },
};

const LOCALE: Record<Lang, string> = { en: "en-CA", zh: "zh-CN", ko: "ko-KR" };

interface SlotDay {
  date: string;
  slots: string[];
}

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      remove: (id: string) => void;
    };
  }
}

// Free times per service, kept for 60 s and shared by every panel on the
// page: going back and forth between steps doesn't wait for the server
// again, and a short list can be fetched before the patient taps.
const SLOTS_MS = 60_000;
const slotsCache = new Map<string, { at: number; days: Promise<SlotDay[]> }>();

function fetchSlots(clinicId: string, serviceId: string, fresh = false): Promise<SlotDay[]> {
  const key = `${clinicId}|${serviceId}`;
  const hit = slotsCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < SLOTS_MS) return hit.days;
  const days = fetch(`/api/booking/slots?clinicId=${clinicId}&service=${encodeURIComponent(serviceId)}`).then(
    async (res) => {
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      return data.days as SlotDay[];
    }
  );
  slotsCache.set(key, { at: Date.now(), days });
  days.catch(() => slotsCache.delete(key)); // never keep a failure
  return days;
}

function label(s: BookingServiceInfo, lang: Lang) {
  return s.label[lang] ?? s.label.en;
}

export default function BookingPanel({
  clinicId,
  info,
  lang,
  initialKind,
  initialServicePrefix,
  sessionId,
  onBack,
  onDone,
  phone,
}: Props) {
  const t = T[lang];
  const hasOnline = info.services.some((s) => s.kind === "online");
  const hasVisit = info.services.some((s) => s.kind === "visit");
  const [kind, setKind] = useState<"online" | "visit" | null>(
    initialKind && info.services.some((s) => s.kind === initialKind)
      ? initialKind
      : hasOnline && hasVisit
        ? null
        : hasOnline
          ? "online"
          : "visit"
  );
  const [prefix, setPrefix] = useState<string | null>(() =>
    initialServicePrefix &&
    info.services.some((s) => s.id.startsWith(initialServicePrefix) && (!initialKind || s.kind === initialKind))
      ? initialServicePrefix
      : null
  );
  const kindServices = info.services.filter((s) => s.kind === kind && (!prefix || s.id.startsWith(prefix)));
  const [chosen, setChosen] = useState<BookingServiceInfo | null>(null);
  const [days, setDays] = useState<SlotDay[] | null>(null);
  const [day, setDay] = useState<string | null>(null);
  // Month shown in the calendar ("YYYY-MM"); null = the first month with a free slot.
  const [month, setMonth] = useState<string | null>(null);
  const [start, setStart] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", phone: "", email: "", note: "", website: "" });
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const tsRef = useRef<HTMLDivElement>(null);

  // A kind with a single service skips the service-choice step.
  const service = chosen ?? (kind && kindServices.length === 1 ? kindServices[0] : null);

  // Bumped to force a fresh availability fetch (e.g. after "slot just taken").
  const [reloadKey, setReloadKey] = useState(0);
  const serviceId = service?.id;
  useEffect(() => {
    if (!serviceId) return;
    let cancelled = false;
    // reloadKey > 0 = after "that time was just taken": skip the cache.
    fetchSlots(clinicId, serviceId, reloadKey > 0)
      .then((d) => {
        if (cancelled) return;
        setDays(d);
      })
      .catch(() => {
        if (cancelled) return;
        setDays([]);
        setError(t.failed);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, serviceId, reloadKey, t.failed]);

  // A short choice (e.g. the two in-person consultations): fetch their free
  // times while the patient reads the list.
  const shortList = !service && kind && kindServices.length <= 3 ? kindServices.map((s) => s.id).join(",") : "";
  useEffect(() => {
    if (!shortList) return;
    for (const id of shortList.split(",")) fetchSlots(clinicId, id).catch(() => {});
  }, [clinicId, shortList]);

  // Cloudflare Turnstile (bot check) on the details step.
  const needsDetails = !!start && !done;
  useEffect(() => {
    if (!needsDetails || !info.turnstileSiteKey || !tsRef.current) return;
    let widgetId: string | undefined;
    let cancelled = false;
    function render() {
      if (cancelled || !window.turnstile || !tsRef.current) return;
      widgetId = window.turnstile.render(tsRef.current, {
        sitekey: info.turnstileSiteKey,
        callback: (tk: string) => setToken(tk),
        "expired-callback": () => setToken(""),
        language: lang === "zh" ? "zh-cn" : lang,
        // The panel is always light; "auto" would turn dark with the OS theme.
        theme: "light",
      });
    }
    if (window.turnstile) render();
    else {
      const existing = document.getElementById("cf-turnstile-script");
      const s = existing ?? document.createElement("script");
      if (!existing) {
        s.id = "cf-turnstile-script";
        (s as HTMLScriptElement).src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        (s as HTMLScriptElement).async = true;
        document.head.appendChild(s);
      }
      s.addEventListener("load", render);
    }
    return () => {
      cancelled = true;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [needsDetails, info.turnstileSiteKey, lang]);

  function dayLabel(date: string) {
    return new Intl.DateTimeFormat(LOCALE[lang], {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(new Date(`${date}T12:00:00Z`));
  }
  function timeLabel(iso: string) {
    return new Intl.DateTimeFormat(LOCALE[lang], {
      hour: "numeric",
      minute: "2-digit",
      timeZone: info.timezone,
    }).format(new Date(iso));
  }
  function fullLabel(iso: string) {
    return new Intl.DateTimeFormat(LOCALE[lang], {
      weekday: "long",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: info.timezone,
    }).format(new Date(iso));
  }

  function monthLabel(ym: string) {
    return new Intl.DateTimeFormat(LOCALE[lang], { year: "numeric", month: "long", timeZone: "UTC" }).format(
      new Date(`${ym}-01T12:00:00Z`)
    );
  }
  function shiftMonth(ym: string, n: number) {
    const [y, m] = ym.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
  }
  // Sunday-first weekday initials, localized (2023-01-01 was a Sunday).
  const weekdayNames = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(LOCALE[lang], { weekday: "narrow", timeZone: "UTC" }).format(
      new Date(Date.UTC(2023, 0, 1 + i, 12))
    )
  );
  function hourInZone(iso: string) {
    return Number(
      new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: info.timezone }).format(new Date(iso))
    );
  }

  function back() {
    setError(null);
    if (start) return setStart(null);
    if (day) return setDay(null);
    if (service) {
      setDays(null);
      setDay(null);
      setMonth(null);
      if (chosen) return setChosen(null); // back to the service list
      if (prefix) return setPrefix(null); // single narrowed service -> full list
      if (hasOnline && hasVisit) return setKind(null);
      return onBack();
    }
    if (prefix) return setPrefix(null); // narrowed list -> full list of this kind
    if (kind && hasOnline && hasVisit) return setKind(null);
    onBack();
  }

  async function submit() {
    if (!service || !start) return;
    const f = form;
    if (!f.name.trim() || !/^[0-9+()\-.\s]{7,25}$/.test(f.phone.trim()) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())) {
      setError(t.invalid);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/booking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clinicId,
          serviceId: service.id,
          start,
          name: f.name,
          phone: f.phone,
          email: f.email,
          note: f.note,
          website: f.website,
          lang,
          sessionId,
          turnstileToken: token,
        }),
      });
      const data = await res.json();
      if (res.status === 409) {
        setStart(null);
        setError(t.taken);
        setDays(null);
        setReloadKey((k) => k + 1);
        return;
      }
      if (!res.ok) throw new Error(data.error);
      // That time is gone now - every service's cached times may include it.
      slotsCache.clear();
      setDone(true);
      // Summary goes into the chat as an assistant message - service + time
      // only, never the patient's details.
      onDone(`✅ ${t.doneTitle} ${label(service, lang)} · ${fullLabel(start)}`);
    } catch {
      setError(t.failed);
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "w-full rounded-xl border border-black/10 bg-white px-3 py-2.5 text-base text-neutral-900 outline-none focus:border-neutral-400 sm:text-sm";
  const btnCls =
    "rounded-xl border border-black/10 bg-white px-4 py-3 text-left text-sm font-medium text-neutral-800 transition hover:border-black/20 hover:bg-neutral-50";

  const header = (title: string) => (
    <div className="mb-3 flex items-center gap-2">
      {!done && (
        <button onClick={back} className="rounded px-1 text-lg leading-none text-neutral-500 hover:text-neutral-900" aria-label={t.back}>
          ←
        </button>
      )}
      <h3 className="text-sm font-semibold text-neutral-900">{title}</h3>
    </div>
  );

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3 text-neutral-900">
      {done && start && service ? (
        <div className="space-y-3 text-sm">
          <h3 className="text-base font-semibold">✅ {t.doneTitle}</h3>
          <p className="font-medium">{label(service, lang)}</p>
          <p>{fullLabel(start)}</p>
          <p className="text-neutral-600">
            {t.doneBody} {service.kind === "online" && t.doneOnline}
          </p>
          <button onClick={onBack} className={btnCls + " w-full text-center"}>
            {t.close}
          </button>
        </div>
      ) : !kind ? (
        <div>
          {header(t.chooseKind)}
          <div className="flex flex-col gap-2">
            {hasOnline && (
              <button className={btnCls} onClick={() => setKind("online")}>
                💻 {t.online} <span className="font-normal text-neutral-500">· {t.onlineSub}</span>
              </button>
            )}
            {hasVisit && (
              <button className={btnCls} onClick={() => setKind("visit")}>
                🏥 {t.visit} <span className="font-normal text-neutral-500">· {t.visitSub}</span>
              </button>
            )}
          </div>
        </div>
      ) : !service ? (
        <div>
          {header(prefix ? t.chooseConsultation : t.chooseService)}
          <div className="flex flex-col gap-2">
            {kindServices.map((s) => (
              <button key={s.id} className={btnCls} onClick={() => setChosen(s)}>
                {label(s, lang)} <span className="font-normal text-neutral-500">· {s.minutes} {t.minutes}</span>
              </button>
            ))}
          </div>
        </div>
      ) : !day ? (
        <div>
          {header(t.chooseDate)}
          <p className="mb-3 text-xs text-neutral-500">
            {label(service, lang)} · {service.minutes} {t.minutes}
          </p>
          {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {days === null ? (
            <p className="text-sm text-neutral-500">{t.loading}</p>
          ) : days.length === 0 ? (
            <p className="text-sm text-neutral-600">
              {t.noSlots}
              {phone && (
                <>
                  {" "}
                  <a className="underline" href={`tel:+1${phone.replace(/\D/g, "")}`}>
                    {phone}
                  </a>
                </>
              )}
            </p>
          ) : (
            (() => {
              const open = new Set(days.map((d) => d.date));
              const firstMonth = days[0].date.slice(0, 7);
              const lastMonth = days[days.length - 1].date.slice(0, 7);
              const ym = month ?? firstMonth;
              const [y, m] = ym.split("-").map(Number);
              const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
              const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
              const cells: (string | null)[] = [
                ...Array.from({ length: lead }, () => null),
                ...Array.from({ length: count }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`),
              ];
              const navCls =
                "flex h-8 w-8 items-center justify-center rounded-full text-lg text-neutral-600 hover:bg-neutral-100 disabled:opacity-25 disabled:hover:bg-transparent";
              return (
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <button className={navCls} disabled={ym <= firstMonth} onClick={() => setMonth(shiftMonth(ym, -1))} aria-label={t.prevMonth}>
                      ‹
                    </button>
                    <span className="text-sm font-semibold">{monthLabel(ym)}</span>
                    <button className={navCls} disabled={ym >= lastMonth} onClick={() => setMonth(shiftMonth(ym, 1))} aria-label={t.nextMonth}>
                      ›
                    </button>
                  </div>
                  <div className="grid grid-cols-7 gap-1 text-center">
                    {weekdayNames.map((w, i) => (
                      <span key={i} className="pb-1 text-xs text-neutral-400">
                        {w}
                      </span>
                    ))}
                    {cells.map((date, i) =>
                      date === null ? (
                        <span key={`b${i}`} />
                      ) : open.has(date) ? (
                        <button
                          key={date}
                          onClick={() => setDay(date)}
                          className="aspect-square rounded-full text-sm font-medium text-neutral-900 ring-1 ring-black/10 hover:bg-(--chat-accent,#171717) hover:text-white"
                          aria-label={dayLabel(date)}
                        >
                          {Number(date.slice(8))}
                        </button>
                      ) : (
                        <span key={date} className="flex aspect-square items-center justify-center text-sm text-neutral-300">
                          {Number(date.slice(8))}
                        </span>
                      )
                    )}
                  </div>
                  <p className="mt-3 text-xs text-neutral-500">{t.times}</p>
                </div>
              );
            })()
          )}
        </div>
      ) : !start ? (
        <div>
          {header(t.chooseTime)}
          {/* The chosen day, collapsed - tap to go back to the calendar. */}
          <div className="mb-3 flex items-center justify-between rounded-xl bg-neutral-100 px-3 py-2.5 text-sm">
            <span>
              📅 <strong>{dayLabel(day)}</strong>
              <span className="text-neutral-500">
                {" "}
                · {label(service, lang)}
              </span>
            </span>
            <button onClick={() => setDay(null)} className="shrink-0 pl-2 text-xs font-medium underline">
              {t.change}
            </button>
          </div>
          {error && <p className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          {(() => {
            if (days === null) return <p className="text-sm text-neutral-500">{t.loading}</p>;
            const slots = days.find((d) => d.date === day)?.slots ?? [];
            if (slots.length === 0) return <p className="mb-3 text-sm text-neutral-600">{t.taken}</p>;
            const groups = [
              { name: t.morning, items: slots.filter((x) => hourInZone(x) < 12) },
              { name: t.afternoon, items: slots.filter((x) => hourInZone(x) >= 12) },
            ].filter((g) => g.items.length > 0);
            return groups.map((g) => (
              <div key={g.name} className="mb-3">
                <p className="mb-1.5 text-xs font-medium text-neutral-500">{g.name}</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {g.items.map((x) => (
                    <button
                      key={x}
                      onClick={() => setStart(x)}
                      className="rounded-lg border border-black/10 bg-white py-2 text-sm hover:border-transparent hover:bg-(--chat-accent,#171717) hover:text-white"
                    >
                      {timeLabel(x)}
                    </button>
                  ))}
                </div>
              </div>
            ));
          })()}
          <p className="text-xs text-neutral-500">{t.times}</p>
        </div>
      ) : (
        <div>
          {header(t.details)}
          <p className="mb-3 rounded-lg bg-neutral-100 px-3 py-2 text-sm">
            <strong>{label(service, lang)}</strong>
            <br />
            {fullLabel(start)}
          </p>
          <div className="space-y-2">
            <input className={inputCls} placeholder={t.name} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className={inputCls} placeholder={t.phone} autoComplete="tel" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <input className={inputCls} placeholder={t.email} autoComplete="email" inputMode="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <textarea className={inputCls} rows={2} maxLength={500} placeholder={t.note} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            {/* Honeypot: invisible to people, tempting to bots. */}
            <input
              tabIndex={-1}
              autoComplete="off"
              aria-hidden
              className="absolute -left-2499.75 h-0 w-0 opacity-0"
              value={form.website}
              onChange={(e) => setForm({ ...form, website: e.target.value })}
              name="website"
            />
          </div>
          <p className="mt-2 text-xs text-neutral-500">{t.privacy}</p>
          <div ref={tsRef} className="mt-2" />
          {error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button
            onClick={submit}
            disabled={busy || (!!info.turnstileSiteKey && !token)}
            className="mt-3 w-full rounded-xl bg-(--chat-accent,#171717) px-4 py-3 text-sm font-medium text-white disabled:opacity-40"
          >
            {busy ? t.saving : t.confirm}
          </button>
        </div>
      )}
    </div>
  );
}
