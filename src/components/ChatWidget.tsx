"use client";

import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import BookingPanel, { type BookingInfo } from "./BookingPanel";

interface ChatWidgetProps {
  clinicId: string;
  clinicName?: string;
  // Which quick-reply set to show (see QUICK_REPLIES_BY_VERTICAL below) -
  // purely a UI choice, duplicated here the same way clinicName already is
  // (via the embed snippet / URL params) rather than fetched, so the quick
  // replies render instantly with no extra round-trip before first paint.
  // Not safety-relevant: the actual escalation gate and system prompt are
  // selected server-side from the clinic's real `vertical` column (see
  // src/lib/safety/), independent of whatever this prop claims.
  vertical?: string;
  // "bubble" (default) = the floating launcher + panel used by public/embed.js.
  // "panel" = host-provided launcher: the site owns the button and iframe, so
  // we render ONLY the open panel filling the iframe, never post resize
  // messages, and tell the host when the user hits our close button.
  mode?: "bubble" | "panel";
  lang?: Lang;
  // Pre-selects the first step in panel mode (see INTENT_MESSAGES).
  intent?: string;
  // Hex colour (already validated by the page) for header/send button/user bubbles.
  accent?: string;
}

type Lang = "en" | "zh" | "ko";

interface Message {
  role: "user" | "assistant";
  content: string;
  escalate?: boolean;
  // Set by /api/chat when the patient wants to book and this clinic uses
  // in-chat (Google Calendar) booking - renders a "Book now" button.
  action?: "book";
  // Which booking choice the Book button opens (see /api/chat BOOK_TOKEN_RE).
  bookTarget?: "online" | "consultation" | "visit";
}

// Matches the panel-exit animation's duration in globals.css - how long
// closeChat() keeps the panel mounted so the exit animation can finish
// before it's actually removed.
const PANEL_EXIT_MS = 220;

// Shown once, before the first message - guided quick replies reduce
// blank-input drop-off and convert better than an empty text box alone.
// Free text stays available the whole time; these are just a head start.
// One set per vertical (see src/lib/safety/ for the matching prompt/safety
// packs) - a law firm has no "insurance & billing" concept, so reusing the
// clinic set verbatim would show a nonsensical button.
const QUICK_REPLIES_BY_VERTICAL: Record<string, { label: string; message: string }[]> = {
  // A single regular space between the emoji and label collapses visually
  // tight against some emoji glyphs' own right-side bearing - adding a
  // non-breaking space (U+00A0) alongside it, rather than just another
  // regular space, actually widens the gap instead of being collapsed away
  // like a repeated regular space would be.
  clinic: [
    { label: "🩺  Our services", message: "What services do you offer?" },
    { label: "📅  Book appointment", message: "How do I book an appointment?" },
    { label: "🕒  Hours & location", message: "What are your hours and where are you located?" },
    { label: "💳  Insurance & billing", message: "Do you offer direct billing or accept ICBC claims?" },
    {
      label: "🤕  Not sure what I need",
      message: "I'm not sure which service I need - can you help me figure out what to book?",
    },
  ],
  law_firm: [
    { label: "⚖️  Practice areas", message: "What areas do you practice in?" },
    { label: "📅  Book a consultation", message: "How do I book a consultation?" },
    { label: "🕒  Hours & location", message: "What are your hours and where are you located?" },
    {
      label: "🤔  Not sure what I need",
      message: "I'm not sure which practice area I need - can you help me figure out what to book?",
    },
  ],
};

const UI_STRINGS: Record<
  Lang,
  { assistant: string; greeting: string; placeholder: string; startOver: string; close: string; send: string; book: string }
> = {
  en: {
    assistant: "AI Assistant",
    greeting: "Hi! How can we help?",
    placeholder: "Type in English, 한국어, or 中文...",
    startOver: "Start over",
    close: "Close chat",
    send: "Send message",
    book: "📅  Book now",
  },
  zh: {
    assistant: "AI 助手",
    greeting: "您好!请问有什么可以帮您?",
    placeholder: "可用中文、English 或 한국어 输入...",
    startOver: "重新开始",
    close: "关闭",
    send: "发送",
    book: "📅  立即预约",
  },
  ko: {
    assistant: "AI 어시스턴트",
    greeting: "안녕하세요! 무엇을 도와드릴까요?",
    placeholder: "한국어, English, 中文로 입력하세요...",
    startOver: "처음부터",
    close: "닫기",
    send: "보내기",
    book: "📅  예약하기",
  },
};

// Input placeholder override for verticals whose knowledge base isn't in all
// three languages (YING MA's is English + Chinese only, so don't invite Korean).
const PLACEHOLDER_BY_VERTICAL: Record<string, Partial<Record<Lang, string>>> = {
  tcm_clinic: {
    en: "Type in English or 中文...",
    zh: "可用中文或 English 输入...",
    ko: "English 또는 中文로 입력하세요...",
  },
};

// Localized quick replies for verticals that serve a multilingual audience
// (falls back to QUICK_REPLIES_BY_VERTICAL, English-only, when a vertical/lang
// pair isn't listed here).
const QUICK_REPLIES_I18N: Record<string, Partial<Record<Lang, { label: string; message: string }[]>>> = {
  tcm_clinic: {
    en: [
      { label: "🌿  Our services", message: "What services do you offer?" },
      { label: "💻  Free online consultation", message: "How does the free online consultation work?" },
      { label: "📅  Book a visit", message: "How do I book a visit?" },
      { label: "🕒  Hours & location", message: "What are your hours and where are you located?" },
      { label: "🚗  ICBC", message: "Do you accept ICBC claims?" },
    ],
    zh: [
      { label: "🌿  诊疗项目", message: "你们提供哪些服务?" },
      { label: "💻  免费线上咨询", message: "免费线上咨询是怎么进行的?" },
      { label: "📅  预约到店", message: "怎么预约到店就诊?" },
      { label: "🕒  营业时间与地址", message: "你们的营业时间和地址是什么?" },
      { label: "🚗  ICBC", message: "你们接受 ICBC 理赔吗?" },
    ],
  },
};

// First-step pre-selection for host-provided launchers (?intent=...): the
// widget sends this as the opening message, so the site's "Book online
// consultation" button lands the visitor straight in that flow.
// "question" intentionally has no entry - it just shows the greeting.
const INTENT_MESSAGES: Record<string, Record<Lang, string>> = {
  visit: {
    en: "I'd like to book a visit at the clinic.",
    zh: "我想预约到店就诊。",
    ko: "클리닉 방문 예약을 하고 싶어요.",
  },
  // In-person consultation: opens the booking form on the visit services
  // whose id starts with "consultation" (YING MA: treatment vs herbal).
  consultation: {
    en: "I'd like to book an in-person consultation at the clinic.",
    zh: "我想预约到诊问诊。",
    ko: "클리닉 방문 상담을 예약하고 싶어요.",
  },
  "online-consultation": {
    en: "I'd like to book a free online consultation.",
    zh: "我想预约免费线上咨询。",
    ko: "무료 온라인 상담을 예약하고 싶어요.",
  },
};

// Tailwind styling for markdown elements rendered inside a small chat bubble -
// tight spacing, no default browser margins/font sizes.
const markdownComponents = {
  p: (props: React.ComponentPropsWithoutRef<"p">) => (
    <p className="mb-2 last:mb-0" {...props} />
  ),
  ul: (props: React.ComponentPropsWithoutRef<"ul">) => (
    <ul className="mb-2 ml-4 list-disc space-y-0.5 last:mb-0" {...props} />
  ),
  ol: (props: React.ComponentPropsWithoutRef<"ol">) => (
    <ol className="mb-2 ml-4 list-decimal space-y-0.5 last:mb-0" {...props} />
  ),
  strong: (props: React.ComponentPropsWithoutRef<"strong">) => (
    <strong className="font-semibold" {...props} />
  ),
  h1: (props: React.ComponentPropsWithoutRef<"h1">) => (
    <h3 className="mb-1 mt-2 font-semibold first:mt-0" {...props} />
  ),
  h2: (props: React.ComponentPropsWithoutRef<"h2">) => (
    <h3 className="mb-1 mt-2 font-semibold first:mt-0" {...props} />
  ),
  h3: (props: React.ComponentPropsWithoutRef<"h3">) => (
    <h3 className="mb-1 mt-2 font-semibold first:mt-0" {...props} />
  ),
  a: (props: React.ComponentPropsWithoutRef<"a">) => (
    // break-words as a safety net - the system prompt tells Claude to never
    // use a raw URL as link text, but if one ever slips through, this wraps
    // it instead of letting one long unbroken token overflow the bubble.
    <a className="underline wrap-break-word" target="_blank" rel="noopener noreferrer" {...props} />
  ),
};

export default function ChatWidget({
  clinicId,
  clinicName = "Support",
  vertical = "clinic",
  mode = "bubble",
  lang = "en",
  intent,
  accent,
}: ChatWidgetProps) {
  const isPanel = mode === "panel";
  const ui = UI_STRINGS[lang];
  const quickReplies =
    QUICK_REPLIES_I18N[vertical]?.[lang] ??
    QUICK_REPLIES_BY_VERTICAL[vertical] ??
    QUICK_REPLIES_BY_VERTICAL.clinic;
  // Panel mode is always "open" - the host's own button decides when the
  // iframe is visible.
  const [open, setOpen] = useState(isPanel);
  const autoStartedRef = useRef(false);
  // In-chat booking (tenants with booking.provider = "google_calendar"):
  // availability/services are fetched lazily the first time it's needed.
  const [bookingInfo, setBookingInfo] = useState<BookingInfo | null>(null);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [bookingKind, setBookingKind] = useState<"online" | "visit" | undefined>();
  const [bookingServicePrefix, setBookingServicePrefix] = useState<string | undefined>();
  // True only during the close animation - the panel stays mounted (and
  // `open` stays true) for its duration, then closeChat() flips `open` to
  // actually unmount it once the exit animation has had time to finish.
  const [closing, setClosing] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Tracks the in-flight /api/chat request so "start over" can cancel it
  // instead of letting a stale reply land after the conversation's moved on.
  const abortControllerRef = useRef<AbortController | null>(null);
  // Created lazily on first send (a user gesture) rather than on mount, so
  // the browser's autoplay policy doesn't silently block it - reused across
  // the whole conversation instead of a new context per message.
  const audioCtxRef = useRef<AudioContext | null>(null);

  // A random id generated by the browser itself (sessionStorage - cleared
  // when the tab closes, so it roughly tracks one visit), never anything
  // tied to a real identity. Used only to group this visit's click events
  // together in Supabase - see the `events` table in schema.sql.
  function getSessionId(): string {
    try {
      let id = sessionStorage.getItem("chat_session_id");
      if (!id) {
        id = crypto.randomUUID();
        sessionStorage.setItem("chat_session_id", id);
      }
      return id;
    } catch {
      return crypto.randomUUID();
    }
  }

  // Best-effort usage tracking (which quick replies/links get clicked, how
  // often the widget gets opened) so a clinic's usage can be reported on
  // later - fire-and-forget, never blocks or breaks the chat itself if it
  // fails.
  function trackEvent(eventType: string, eventData: Record<string, unknown> = {}) {
    try {
      void fetch("/api/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clinicId, sessionId: getSessionId(), eventType, eventData }),
      }).catch(() => {});
    } catch {
      // Tracking is never allowed to break the chat experience.
    }
  }

  // Delegated click handler on the message list - catches a click on any
  // rendered markdown link (booking/service/phone/email/maps) without
  // needing to thread trackEvent through markdownComponents.
  function handleMessageAreaClick(e: React.MouseEvent<HTMLDivElement>) {
    const anchor = (e.target as HTMLElement).closest("a");
    if (anchor?.href) {
      trackEvent("outbound_link_click", {
        href: anchor.href,
        text: anchor.textContent?.slice(0, 80) ?? "",
      });
    }
  }

  // A short two-tone "ding" for incoming replies, synthesized instead of
  // shipping an audio file - two quick sine tones a few semitones apart
  // reads as a pleasant notification chime rather than a harsh beep.
  function playNotificationSound() {
    try {
      const ctx = audioCtxRef.current ?? new AudioContext();
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") void ctx.resume();

      const now = ctx.currentTime;
      [880, 1175].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const start = now + i * 0.09;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.15, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.2);
      });
    } catch {
      // Not critical to the chat working - skip silently if the browser
      // blocks or doesn't support Web Audio.
    }
  }

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, loading]);

  // When embedded via public/embed.js, this widget renders inside an iframe
  // that's just big enough to hold it - the host page itself can't see past
  // the iframe's edges. Tell the loader script how much room we need so it
  // can grow/shrink the iframe instead of always reserving the full open
  // panel's space (which would block clicks on the host page around the
  // closed button).
  useEffect(() => {
    if (isPanel) return; // host owns sizing in panel mode
    if (window.parent === window) return; // not embedded in an iframe
    window.parent.postMessage(
      { source: "clinic-chat-widget", type: "resize", open },
      "*"
    );
  }, [open, isPanel]);

  // Returns false when in-chat booking isn't available for this clinic (not
  // configured, or the clinic hasn't connected its calendar yet) so callers
  // can fall back to the normal chat answer.
  // /api/booking/config, fetched once per widget (also ahead of time, see
  // the prefetch effect below) so "Book" opens without a wait.
  const bookingInfoRef = useRef<Promise<BookingInfo | null> | null>(null);
  function loadBookingInfo(): Promise<BookingInfo | null> {
    if (!bookingInfoRef.current) {
      bookingInfoRef.current = fetch(`/api/booking/config?clinicId=${clinicId}`)
        .then((res) => res.json())
        .then((data) => (data.enabled ? (data as BookingInfo) : null))
        .catch(() => {
          bookingInfoRef.current = null; // network hiccup: try again next time
          return null;
        });
    }
    return bookingInfoRef.current;
  }

  // Returns false when in-chat booking isn't available for this clinic (not
  // configured, or the clinic hasn't connected its calendar yet) so callers
  // can fall back to the normal chat answer.
  async function openBooking(kind?: "online" | "visit", servicePrefix?: string): Promise<boolean> {
    const info = bookingInfo ?? (await loadBookingInfo());
    if (!info) return false;
    setBookingInfo(info);
    setBookingKind(kind);
    setBookingServicePrefix(servicePrefix);
    setBookingOpen(true);
    return true;
  }

  // Warm the booking config as soon as the chat is visible.
  useEffect(() => {
    if (open || isPanel) void loadBookingInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isPanel]);

  // Panel mode: count the open as a widget_opened event and, if the host
  // passed an intent, kick off that flow once - straight into the booking
  // form when in-chat booking is available, else as an opening chat message.
  useEffect(() => {
    if (!isPanel || autoStartedRef.current) return;
    autoStartedRef.current = true;
    trackEvent("widget_opened");
    const text = intent ? INTENT_MESSAGES[intent]?.[lang] : undefined;
    if (!text) return;
    const kind = intent === "online-consultation" ? "online" : "visit";
    const servicePrefix = intent === "consultation" ? "consultation" : undefined;
    void openBooking(kind, servicePrefix).then((ok) => {
      if (!ok) void sendMessage(text);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function sendMessage(overrideText?: string) {
    const text = (overrideText ?? input).trim();
    if (!text || loading) return;

    setError(null);
    setInput("");
    const history = messages.map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, { role: "user", content: text }]);
    setLoading(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clinicId, message: text, history }),
        signal: controller.signal,
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "The request failed.");
      }

      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: data.reply, escalate: data.escalate, action: data.action, bookTarget: data.bookTarget },
      ]);
      playNotificationSound();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // Cancelled by resetConversation() - the conversation already moved
        // on, so there's nothing to show for this request.
        return;
      }
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  }

  // Full reset, not "show the quick replies again below the old messages" -
  // one unambiguous meaning ("start over") instead of leaving it unclear
  // whether history is kept. Cancels any in-flight reply so it can't land
  // after the reset and get appended to the (now empty) conversation.
  function resetConversation() {
    abortControllerRef.current?.abort();
    // "Start over" also leaves the booking form (back to the first screen).
    setBookingOpen(false);
    setBookingKind(undefined);
    setBookingServicePrefix(undefined);
    setMessages([]);
    setInput("");
    setError(null);
    setLoading(false);
  }

  // Keeps the panel mounted (and playing the panel-exit CSS animation, see
  // globals.css) for PANEL_EXIT_MS before actually unmounting it - without
  // this, {open && <panel/>} would unmount instantly and there'd be nothing
  // left on screen for a close animation to play against.
  function closeChat() {
    if (isPanel) {
      // The host owns the iframe's visibility - ask it to hide the panel.
      window.parent.postMessage({ source: "clinic-chat-widget", type: "close" }, "*");
      return;
    }
    setClosing(true);
    setTimeout(() => {
      setOpen(false);
      setClosing(false);
    }, PANEL_EXIT_MS);
  }

  return (
    <div
      className={
        isPanel
          ? "h-dvh w-full font-sans"
          : "fixed bottom-4 right-4 z-50 flex flex-col items-end gap-3 font-sans"
      }
      style={accent ? ({ "--chat-accent": accent } as React.CSSProperties) : undefined}
    >
      {open && (
        // Full-screen below the sm breakpoint (closed via the header X, not
        // a separate "mobile mode") - a floating 420x760 card above it,
        // same as before, just bigger.
        <div
          className={
            isPanel
              ? "flex h-full w-full flex-col overflow-hidden bg-white text-neutral-900 scheme-light"
              : `fixed inset-0 z-50 flex h-full w-full flex-col overflow-hidden border-0 bg-white text-neutral-900 shadow-none scheme-light sm:static sm:inset-auto sm:h-190 sm:max-h-[calc(100vh-2rem)] sm:w-105 sm:max-w-[calc(100vw-2rem)] sm:animate-none sm:rounded-2xl sm:border sm:border-black/10 sm:shadow-2xl ${
                  closing
                    ? "animate-[panel-exit_220ms_ease-in_forwards]"
                    : "animate-[panel-enter_220ms_ease-out]"
                }`
          }
        >
          <div className="flex items-center justify-between bg-(--chat-accent,#171717) px-4 py-3 text-white">
            <span className="font-medium">
              {clinicName} {ui.assistant}
            </span>
            {/* Fixed-size flex-centered boxes, not just padding around a
                character - different glyphs (↺ vs ✕) have different font
                metrics, so centering via text baseline left them visibly
                misaligned with each other even at identical padding. */}
            <div className="flex items-center gap-1">
              {(messages.length > 0 || bookingOpen) && (
                <button
                  onClick={resetConversation}
                  aria-label={ui.startOver}
                  title={ui.startOver}
                  className="flex h-8 w-8 items-center justify-center rounded text-xl leading-none text-white/80 hover:bg-white/10 hover:text-white"
                >
                  ↺
                </button>
              )}
              <button
                onClick={closeChat}
                aria-label={ui.close}
                className="flex h-8 w-8 items-center justify-center rounded text-xl leading-none text-white/80 hover:bg-white/10 hover:text-white"
              >
                ✕
              </button>
            </div>
          </div>

          {bookingOpen && bookingInfo ? (
            <BookingPanel
              clinicId={clinicId}
              info={bookingInfo}
              lang={lang}
              initialKind={bookingKind}
              initialServicePrefix={bookingServicePrefix}
              sessionId={getSessionId()}
              onBack={() => setBookingOpen(false)}
              onDone={(summary) =>
                setMessages((prev) => [...prev, { role: "assistant", content: summary }])
              }
            />
          ) : (
          <>
          <div
            ref={scrollRef}
            onClick={handleMessageAreaClick}
            className="flex-1 space-y-3 overflow-y-auto px-4 py-3"
          >
            {/* Always visible, not just before the first message - the
                patient can tap another option any time without needing
                "start over" first, and the conversation just continues
                below instead of replacing this with a blank thread. */}
            <div className="flex justify-start">
              {/* Greeting + quick replies as one bubble, same width as a
                  real assistant message (not full-width) - reads as the
                  bot talking and offering options, not a separate menu
                  bolted on below it. */}
              {/* w-full (not just max-w) - the other bubbles only look
                  85% wide because their text is long enough to wrap at
                  that cap; this one's content (short button labels) never
                  needs that much space, so without w-full it just shrinks
                  to fit instead of matching their width. */}
              <div className="w-full max-w-[85%] rounded-2xl bg-neutral-100 p-3 text-sm text-neutral-900">
                <div className="px-2 py-2 font-medium">{ui.greeting}</div>
                {/* Each reply is its own white card inside the grey bubble,
                    not a row separated by a divider line - color contrast
                    against the bubble reads as "button" on its own,
                    without needing a shared background with the greeting. */}
                <div className="mt-1 flex flex-col gap-1.5">
                  {quickReplies.map((qr) => (
                    <button
                      key={qr.label}
                      onClick={() => {
                        trackEvent("quick_reply_click", { label: qr.label });
                        sendMessage(qr.message);
                      }}
                      disabled={loading}
                      className="flex items-center justify-between gap-2 rounded-xl border border-black/10 bg-white px-4 py-3 text-left font-medium text-neutral-700 transition hover:border-black/20 hover:bg-neutral-50 disabled:opacity-40"
                    >
                      <span>{qr.label}</span>
                      <span aria-hidden className="text-neutral-300">
                        ›
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {messages.map((m, i) => (
              <div
                key={i}
                className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-left text-sm ${
                    m.role === "user"
                      ? "whitespace-pre-wrap bg-(--chat-accent,#171717) text-white"
                      : m.escalate
                        ? "border border-red-300 bg-red-50 text-red-900"
                        : "bg-neutral-100 text-neutral-900"
                  }`}
                >
                  {m.role === "assistant" ? (
                    <Markdown
                      remarkPlugins={[remarkBreaks]}
                      components={markdownComponents}
                    >
                      {m.content}
                    </Markdown>
                  ) : (
                    m.content
                  )}
                  {m.action === "book" && (
                    <button
                      onClick={() =>
                        void openBooking(
                          m.bookTarget === "online" ? "online" : m.bookTarget ? "visit" : undefined,
                          m.bookTarget === "consultation" ? "consultation" : undefined
                        )
                      }
                      className="mt-2 w-full rounded-xl bg-(--chat-accent,#171717) px-4 py-2.5 text-sm font-medium text-white"
                    >
                      {ui.book}
                    </button>
                  )}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex justify-start">
                <div className="flex items-center gap-1.5 rounded-2xl bg-neutral-100 px-4 py-4">
                  <span className="h-1.5 w-1.5 rounded-full bg-neutral-400 animate-[bouncy-dot_0.8s_ease-in-out_-0.32s_infinite]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-neutral-400 animate-[bouncy-dot_0.8s_ease-in-out_-0.16s_infinite]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-neutral-400 animate-[bouncy-dot_0.8s_ease-in-out_0s_infinite]" />
                </div>
              </div>
            )}

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
                {error}
              </div>
            )}
          </div>

          <div className="border-t border-black/10 p-3">
            {/* items-center, not items-end - with a single-line textarea,
                items-end aligned the (taller, fixed-height) round send
                button to the textarea's bottom, which pushed it above the
                text instead of centering against it. */}
            <div className="flex items-center gap-2 rounded-2xl border border-black/10 bg-white py-2 pl-4 pr-1.5 focus-within:border-neutral-400">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                rows={1}
                placeholder={PLACEHOLDER_BY_VERTICAL[vertical]?.[lang] ?? ui.placeholder}
                // 16px (text-base) is the iOS Safari/WebKit threshold below
                // which focusing an input auto-zooms the page - stay at that
                // on narrow (phone) viewports, but match the rest of the UI's
                // 14px on desktop where auto-zoom doesn't happen.
                className="max-h-24 flex-1 resize-none bg-transparent py-1 text-base text-neutral-900 outline-none placeholder:text-neutral-400 sm:text-sm"
              />
              <button
                onClick={() => sendMessage()}
                disabled={loading || !input.trim()}
                aria-label={ui.send}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-(--chat-accent,#171717) text-white disabled:opacity-40"
              >
                <span aria-hidden className="text-base leading-none">↑</span>
              </button>
            </div>
          </div>
          </>
          )}
        </div>
      )}

      {!isPanel && (
      <button
        onClick={() => {
          if (open) {
            closeChat();
          } else {
            trackEvent("widget_opened");
            setOpen(true);
          }
        }}
        aria-label={open ? "Close chat" : "Open chat"}
        // On mobile, the open panel is full-screen and covers this button
        // anyway (closing happens via the header X instead) - hide it
        // outright rather than leaving a redundant control floating on top.
        className={`${open ? "hidden sm:flex" : "flex"} h-14 w-14 items-center justify-center rounded-full bg-neutral-900 text-2xl text-white shadow-xl transition hover:scale-105`}
      >
        {open ? "✕" : "💬"}
      </button>
      )}
    </div>
  );
}
