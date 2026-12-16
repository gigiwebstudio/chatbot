import type { Lang } from "./config";

// Booking emails through Resend's REST API (no SDK needed for one endpoint).
// Sent FROM our verified sending address (BOOKING_EMAIL_FROM) with the
// clinic's name as the display name and the clinic's inbox as reply-to -
// same pattern as order-platform.
//
// Privacy: the patient's own confirmation necessarily goes to their address;
// the clinic's "new booking" alert deliberately carries NO patient details
// (service + time only - the details are on the calendar event). Nothing here
// is logged.

export function emailEnabled(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.BOOKING_EMAIL_FROM);
}

function fromWithName(name?: string): string {
  const from = process.env.BOOKING_EMAIL_FROM ?? "";
  if (!name) return from;
  const addr = /<([^>]+)>/.exec(from)?.[1] ?? from;
  return `"${name.replace(/["<>\r\n]/g, "")}" <${addr.trim()}>`;
}

const esc = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

async function send(msg: {
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string; content: string }[];
}): Promise<boolean> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: msg.from,
      to: msg.to,
      reply_to: msg.replyTo,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      attachments: msg.attachments,
    }),
  });
  if (!res.ok) console.error("Booking email failed:", res.status); // status only, never recipients
  return res.ok;
}

// ---------- calendar helpers ----------

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (v: string) => v.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

export function googleAddLink(p: { title: string; start: Date; end: Date; details: string; location?: string }): string {
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: p.title,
    dates: `${icsDate(p.start)}/${icsDate(p.end)}`,
    details: p.details,
  });
  if (p.location) q.set("location", p.location);
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function buildIcs(p: { uid: string; title: string; start: Date; end: Date; details: string; location?: string; url?: string }): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Agora Booking Assistant//EN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${p.uid}@booking.agoraproduction.ca`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(p.start)}`,
    `DTEND:${icsDate(p.end)}`,
    `SUMMARY:${icsText(p.title)}`,
    `DESCRIPTION:${icsText(p.details)}`,
    p.location ? `LOCATION:${icsText(p.location)}` : "",
    p.url ? `URL:${p.url}` : "",
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .filter(Boolean)
    .join("\r\n");
}

// ---------- templates ----------

const T: Record<Lang, Record<string, string>> = {
  en: {
    subject: "Booking confirmed",
    hi: "Hi",
    intro: "Your appointment is booked.",
    when: "When",
    what: "Appointment",
    with: "With",
    where: "Where",
    video: "Video call",
    join: "Join the video call",
    joinNote: "Use this link at your appointment time.",
    add: "Add to Google Calendar",
    ics: "Using Apple or Outlook calendar? Open the attached .ics file.",
    change: "To change or cancel, reply to this email or contact the clinic:",
    emergency: "Not for emergencies - in an emergency, call 911.",
  },
  zh: {
    subject: "预约成功",
    hi: "您好",
    intro: "您的预约已确认。",
    when: "时间",
    what: "项目",
    with: "医师",
    where: "地点",
    video: "视频问诊",
    join: "进入视频问诊",
    joinNote: "请在预约时间使用此链接。",
    add: "添加到 Google 日历",
    ics: "使用 Apple 或 Outlook 日历?请打开附件中的 .ics 文件。",
    change: "如需更改或取消,请直接回复此邮件或联系诊所:",
    emergency: "本服务不用于紧急情况——如遇紧急情况,请拨打 911。",
  },
  ko: {
    subject: "예약이 확정되었습니다",
    hi: "안녕하세요",
    intro: "예약이 완료되었습니다.",
    when: "일시",
    what: "예약 항목",
    with: "담당",
    where: "장소",
    video: "화상 상담",
    join: "화상 상담 입장하기",
    joinNote: "예약 시간에 이 링크로 입장해 주세요.",
    add: "Google 캘린더에 추가",
    ics: "애플이나 아웃룩 캘린더를 쓰신다면 첨부된 .ics 파일을 여세요.",
    change: "변경이나 취소는 이 메일에 답장하시거나 클리닉으로 연락해 주세요:",
    emergency: "응급 상황에는 911에 전화하세요.",
  },
};

const LOCALE: Record<Lang, string> = { en: "en-CA", zh: "zh-CN", ko: "ko-KR" };

export interface BookingEmailInput {
  lang: Lang;
  clinicName: string;
  clinicPhone?: string | null;
  clinicEmail?: string | null;
  senderName?: string;
  replyTo?: string;
  brandColor?: string;
  patientName: string;
  patientEmail: string;
  serviceLabel: string; // in the patient's language
  serviceLabelEn: string;
  kind: "online" | "visit";
  practitioner?: string; // e.g. "Dr. Chunxuan Hua" (name as published, not translated)
  minutes: number;
  start: Date;
  end: Date;
  timeZone: string;
  location?: string;
  meetLink?: string;
  eventId: string;
}

function whenText(lang: Lang, start: Date, tz: string) {
  return new Intl.DateTimeFormat(LOCALE[lang], {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: tz,
    timeZoneName: "short",
  }).format(start);
}

export async function sendPatientConfirmation(b: BookingEmailInput): Promise<boolean> {
  const t = T[b.lang];
  const color = /^#[0-9a-f]{6}$/i.test(b.brandColor ?? "") ? b.brandColor! : "#171717";
  const when = whenText(b.lang, b.start, b.timeZone);
  const where = b.kind === "online" ? t.video : b.location ?? "";
  const title = `${b.clinicName} - ${b.serviceLabel}${b.practitioner ? ` (${b.practitioner})` : ""}`;
  const calDetails = [b.kind === "online" && b.meetLink ? `${t.join}: ${b.meetLink}` : "", b.clinicPhone ? `${b.clinicName}: ${b.clinicPhone}` : ""]
    .filter(Boolean)
    .join("\n");
  const calLocation = b.kind === "online" ? b.meetLink : b.location;
  const addLink = googleAddLink({ title, start: b.start, end: b.end, details: calDetails, location: calLocation });
  const ics = buildIcs({ uid: b.eventId, title, start: b.start, end: b.end, details: calDetails, location: calLocation, url: b.meetLink });

  const contact = [
    b.clinicPhone ? `<a href="tel:+1${b.clinicPhone.replace(/\D/g, "")}" style="color:${color}">${esc(b.clinicPhone)}</a>` : "",
    b.clinicEmail ? `<a href="mailto:${esc(b.clinicEmail)}" style="color:${color}">${esc(b.clinicEmail)}</a>` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const row = (k: string, v: string) =>
    `<tr><td style="padding:6px 12px 6px 0;color:#666;vertical-align:top;white-space:nowrap">${esc(k)}</td><td style="padding:6px 0">${v}</td></tr>`;
  const button = (href: string, label: string, solid: boolean) =>
    `<a href="${esc(href)}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600;${
      solid ? `background:${color};color:#fff` : `border:1px solid ${color};color:${color}`
    }">${esc(label)}</a>`;

  const html = `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#1c1c1c;line-height:1.5">
  <p style="margin:0 0 16px;font-size:18px;font-weight:700;color:${color}">${esc(b.clinicName)}</p>
  <p style="margin:0 0 4px">${esc(t.hi)} ${esc(b.patientName)},</p>
  <p style="margin:0 0 16px">${esc(t.intro)}</p>
  <table style="border-collapse:collapse;font-size:15px;margin-bottom:16px">
    ${row(t.what, `${esc(b.serviceLabel)} (${b.minutes} min)`)}
    ${b.practitioner ? row(t.with, esc(b.practitioner)) : ""}
    ${row(t.when, esc(when))}
    ${row(t.where, esc(where))}
  </table>
  ${b.kind === "online" && b.meetLink ? `<p style="margin:0 0 4px">${button(b.meetLink, t.join, true)}</p><p style="margin:0 0 16px;font-size:13px;color:#666">${esc(t.joinNote)}</p>` : ""}
  <p style="margin:0 0 4px">${button(addLink, t.add, !(b.kind === "online" && b.meetLink))}</p>
  <p style="margin:0 0 20px;font-size:13px;color:#666">${esc(t.ics)}</p>
  <p style="margin:0 0 4px;font-size:14px">${esc(t.change)}</p>
  <p style="margin:0 0 20px;font-size:14px">${contact}</p>
  <p style="margin:0;font-size:12px;color:#888">${esc(t.emergency)}</p>
</div>`.trim();

  const text = [
    b.clinicName,
    "",
    `${t.hi} ${b.patientName},`,
    t.intro,
    "",
    `${t.what}: ${b.serviceLabel} (${b.minutes} min)`,
    ...(b.practitioner ? [`${t.with}: ${b.practitioner}`] : []),
    `${t.when}: ${when}`,
    `${t.where}: ${where}`,
    b.kind === "online" && b.meetLink ? `${t.join}: ${b.meetLink}` : "",
    "",
    `${t.add}: ${addLink}`,
    "",
    t.change,
    [b.clinicPhone, b.clinicEmail].filter(Boolean).join(" · "),
    "",
    t.emergency,
  ]
    .filter((l, i, a) => !(l === "" && a[i - 1] === ""))
    .join("\n");

  return send({
    from: fromWithName(b.senderName ?? b.clinicName),
    to: [b.patientEmail],
    replyTo: b.replyTo ?? b.clinicEmail ?? undefined,
    subject: `${t.subject} - ${b.clinicName}`,
    html,
    text,
    attachments: [{ filename: "appointment.ics", content: Buffer.from(ics).toString("base64") }],
  });
}

// Alert to the clinic. Bilingual EN / 中文, service + time only.
export async function sendClinicAlert(b: BookingEmailInput, to: string[]): Promise<boolean> {
  if (to.length === 0) return true;
  const whenEn = whenText("en", b.start, b.timeZone);
  const whenZh = whenText("zh", b.start, b.timeZone);
  const withWho = b.practitioner ? ` with ${b.practitioner}` : "";
  const lines = [
    `New booking / 新预约: ${b.serviceLabelEn}${withWho} (${b.minutes} min)`,
    `${whenEn}`,
    `${whenZh}`,
    b.kind === "online" ? "Online (Google Meet link is on the calendar event) / 线上问诊(Meet 链接在日历活动中)" : "In clinic / 到诊所就诊",
    "",
    "Patient details are on the Google Calendar event. / 患者信息请查看 Google 日历活动。",
  ];
  return send({
    from: fromWithName(b.senderName ?? b.clinicName),
    to,
    subject: `New booking / 新预约 - ${b.serviceLabelEn}${withWho} - ${whenEn}`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;line-height:1.6">${lines.map((l) => (l ? `<p style="margin:0">${esc(l)}</p>` : "<br>")).join("")}</div>`,
    text: lines.join("\n"),
  });
}
