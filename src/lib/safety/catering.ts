import type { ClinicContact } from "@/lib/supabase";
import { buildEscalationResponse as buildEmergencyResponse, detectEscalation as detectEmergency } from "./clinic";
import { detectLanguage, type SafetyPack, type SupportedLanguage } from "./types";

// Catering (first tenant: Dale's Food Products & Catering). Same deterministic,
// pre-LLM gate as the other packs (see src/lib/safety/clinic.ts for why it's
// keyword-based). Two kinds of escalation:
//
// 1. A medical emergency happening now (a guest's allergic reaction at an
//    event, can't breathe, ...) -> the clinic pack's 911 message, unchanged.
// 2. Any allergy / intolerance / cross-contamination question, or a food
//    safety complaint -> staff only. Whether a dish is safe for someone with
//    an allergy depends on recipes and kitchen handling the knowledge base
//    doesn't (and shouldn't) try to describe, and a wrong "yes, it's nut-free"
//    can put a guest in hospital. So the model never sees these questions.
//
// Plain dietary preferences (vegetarian dishes, halal, spice level) stay on
// the normal path: the prompt only lets the model answer from the knowledge
// base and never claim a dish is "free of" anything.
const ALLERGY_PATTERNS: (string | RegExp)[] = [
  // English. \b on short words so "nut" doesn't catch "nutrition"/"donut".
  /\ballerg/i, // allergy, allergies, allergic, allergen
  /\bintoleran(t|ce)/i,
  /\bc(o)?eliac/i,
  /\bgluten/i,
  /\bpeanuts?\b/i,
  /\b(tree )?nuts?\b/i,
  /\bnut[- ]free\b/i,
  /\b(almond|cashew|walnut|pecan|pistachio|hazelnut)s?\b/i,
  /\bshellfish\b/i,
  /\b(shrimp|prawn|crab|lobster)s?\b.{0,30}\b(free|safe|contain|in it|inside)\b/i,
  /\bsesame\b/i,
  /\bsoy(bean)?s?\b/i,
  /\blactose\b/i,
  /\bdairy[- ]free\b/i,
  /\begg[- ]free\b/i,
  /\bepi[- ]?pen\b/i,
  /\bcross[- ]?contam/i,
  /\banaphyla/i,
  /\bfood poisoning\b/i,
  /\b(got|get|getting|made (me|us|them)|were|was|feel(ing)?) sick\b/i,
  // Korean
  "알레르기",
  "알러지",
  "알레르겐",
  /불내증/,
  "글루텐",
  "셀리악",
  "땅콩",
  "견과",
  "갑각류",
  "참깨",
  "유당",
  /대두|콩\s?알레르기/,
  "에피펜",
  "식중독",
  /먹고.{0,6}(아팠|탈\s?났|배탈)/,
  // Chinese (Simplified & Traditional)
  "过敏",
  "過敏",
  "麸质",
  "麩質",
  "乳糜泻",
  "乳糜瀉",
  "花生",
  "坚果",
  "堅果",
  "贝类",
  "貝類",
  "芝麻",
  "乳糖不耐",
  "食物中毒",
];

function matches(patterns: (string | RegExp)[], message: string): boolean {
  const normalized = message.toLowerCase();
  return patterns.some((p) => (typeof p === "string" ? normalized.includes(p.toLowerCase()) : p.test(message)));
}

function detectAllergyOrFoodSafety(message: string): boolean {
  return matches(ALLERGY_PATTERNS, message);
}

function detectEscalation(message: string): boolean {
  return detectEmergency(message) || detectAllergyOrFoodSafety(message);
}

function contactLines(clinic: ClinicContact | null): string[] {
  const lines: string[] = [];
  if (clinic?.phone) lines.push(`📞 [${clinic.phone}](tel:+1${clinic.phone.replace(/\D/g, "")})`);
  if (clinic?.email) lines.push(`📧 [${clinic.email}](mailto:${clinic.email})`);
  return lines;
}

const ALLERGY_LINES: Record<SupportedLanguage, (name: string) => string[]> = {
  en: (name) => [
    "For allergies and dietary safety, please check directly with our team - I can't confirm ingredients or whether a dish is safe for an allergy.",
    "",
    `${name} can go over the menu with you and tell you what's possible for your guests:`,
  ],
  ko: (name) => [
    "알레르기와 식품 안전에 관한 내용은 직원에게 직접 확인해 주세요. 저는 재료나 알레르기 안전 여부를 확인해 드릴 수 없습니다.",
    "",
    `${name}에서 메뉴를 함께 확인하고 손님들께 맞는 방법을 안내해 드립니다:`,
  ],
  zh: (name) => [
    "关于过敏和食品安全,请直接向我们的团队确认——我无法确认食材,也无法判断某道菜是否适合过敏人士。",
    "",
    `${name}可以和您一起看菜单,告诉您能为宾客做哪些安排:`,
  ],
};

function buildEscalationResponse(
  clinic: ClinicContact | null,
  language: SupportedLanguage = "en",
  message = ""
): string {
  // A reaction happening right now is a 911 situation first.
  if (!message || detectEmergency(message)) return buildEmergencyResponse(clinic, language);
  const name = clinic?.name ?? { en: "Our team", ko: "저희 팀", zh: "我们的团队" }[language];
  return [...ALLERGY_LINES[language](name), ...contactLines(clinic)].join("\n");
}

// --- Reply backstops -------------------------------------------------------
// The knowledge base has no prices and no availability on purpose: prices come
// from the order platform (shown in the booking form), and dates from the
// live calendar. Any price or "that date is open" in a reply was invented.

const PRICE_RE =
  /\$\s?\d|\b\d[\d,.]*\s?(dollars?|cad|bucks)\b|\bcad\s?\d|\d\s?(달러|불)|\d\s?(加元|加币|元)/i;

const AVAILABILITY_WORD_RE =
  /\b(available|availability|open|free|booked|fully booked|taken)\b|가능|비어|예약\s?됐|마감|有空|可以预[订約约]|已满|已滿|订满|訂滿/i;
const DATE_RE = new RegExp(
  [
    "\\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\\b\\.?\\s*\\d",
    "\\b(mon|tues|wednes|thurs|fri|satur|sun)day\\b",
    "\\b(this|next) (weekend|week)\\b",
    "\\d{4}-\\d{2}-\\d{2}",
    "\\d{1,2}\\s?월\\s?\\d{1,2}\\s?일",
    "\\d{1,2}\\s?月\\s?\\d{1,2}\\s?[日号號]",
    "(월|화|수|목|금|토|일)요일",
    "(星期|周|週|礼拜|禮拜)[一二三四五六日天]",
  ].join("|"),
  "i"
);

function claimsAvailability(reply: string): boolean {
  return reply
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .some((sentence) => AVAILABILITY_WORD_RE.test(sentence) && DATE_RE.test(sentence));
}

const SCREENED_REPLY: Record<SupportedLanguage, { price: string; date: string }> = {
  en: {
    price:
      "I can't quote prices here. When you choose a package and guest count in the booking form, you'll see the price, and anything custom gets a quote from our team.",
    date: "I can't check dates here. The booking form shows which dates are still open for your event.",
  },
  ko: {
    price:
      "여기서는 가격을 안내해 드릴 수 없습니다. 예약폼에서 패키지와 인원을 고르시면 가격이 표시되고, 맞춤 요청은 저희 팀이 견적을 보내드립니다.",
    date: "여기서는 날짜를 확인해 드릴 수 없습니다. 예약폼에서 행사 가능한 날짜를 바로 보실 수 있습니다.",
  },
  zh: {
    price: "我无法在这里报价。在预订表单中选择套餐和人数后即可看到价格,定制需求会由我们的团队报价。",
    date: "我无法在这里查询日期。预订表单会显示您活动可选的日期。",
  },
};

function screenReply(reply: string): string | null {
  const kind = PRICE_RE.test(reply) ? "price" : claimsAvailability(reply) ? "date" : null;
  if (!kind) return null;
  // [[BOOK]] opens the site's booking form for tenants with in-chat booking;
  // the chat route strips it for everyone else.
  return `${SCREENED_REPLY[detectLanguage(reply)][kind]}\n[[BOOK]]`;
}

export const cateringSafetyPack: SafetyPack = {
  detectEscalation,
  buildEscalationResponse,
  screenReply,
};

// Exported for scripts/test-catering-safety.ts.
export const _test = { detectAllergyOrFoodSafety, claimsAvailability, PRICE_RE };
