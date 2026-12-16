import type { ClinicContact } from "@/lib/supabase";
import { clinicSafetyPack } from "./clinic";
import { detectLanguage, type SafetyPack, type SupportedLanguage } from "./types";

// TCM/acupuncture clinics (BC: CHCPBC-regulated). Reuses the medical
// emergency gate unchanged, and adds two things the generic clinic pack
// doesn't have:
//   1. A deterministic gate for herb/formula/dose/diagnosis requests - the
//      bot must NEVER answer those (a practitioner decides after a
//      consultation), so this doesn't rely on the LLM following a prompt rule.
//   2. A post-check that blocks outcome claims ("cure", "guaranteed", 治愈,
//      保证) if the model ever produces one.

// RegExp for the same reason as the emergency list (see clinic.ts): natural
// speech inserts words between the concepts ("what herbs would be good for").
const HERB_OR_DIAGNOSIS_PATTERNS: RegExp[] = [
  // English
  /\b(which|what|any)\s+(chinese\s+|herbal\s+)?(herbs?|herbal\s+(medicine|formulas?|remed\w*|granules?)|formulas?|granules?|supplements?)\b(?!.{0,40}\b(cost|costs|price|prices|fee|fees)\b).{0,40}\b(should|can|could|would|do|does|for|good|best|help|take|use)\b/i,
  /\b(recommend|suggest|prescribe|give me)\b.{0,30}\b(herbs?|herbal|formulas?|granules?|supplements?)\b/i,
  /\b(dose|dosage)\b/i,
  // Only the "how much should I take" reading - "how much is shipping for
  // herbs" is a price question the KB can answer.
  /\bhow (much|many)\b.{0,25}\b(herbs?|granules?|pills?|capsules?)\b.{0,20}\b(should|do i|can i|to take|a day|per day|daily)\b/i,
  /\bhow (much|many)\b.{0,12}\b(should|do) i (take|use|drink)\b/i,
  /\bdiagnos(e|is|ed)\b/i,
  /\bwhat('s| is) wrong with me\b/i,
  // Chinese (Simplified & Traditional)
  /(什么|什麼|哪些|哪种|哪種|吃什么|吃什麼).{0,4}(中药|中藥|草药|草藥|药方|藥方|方子|药|藥)/,
  /(推荐|推薦|建议|建議).{0,6}(中药|中藥|草药|草藥|药方|藥方|方子)/,
  /(开|開|给我|給我).{0,3}(药方|藥方|方子|处方|處方)/,
  /(剂量|劑量|用量|吃多少)/,
  /(诊断|診斷|我是不是得了|我得了什么|我得了什麼)/,
  // Korean
  /(어떤|무슨).{0,6}(한약|약재|처방)/,
  /(한약|처방).{0,6}(추천|알려)/,
  /(용량|복용량)/,
  /진단/,
];

// "Who prescribes herbs?" / "Can Dr. Ma prescribe herbs?" ask who does what
// (the KB answers: only Dr. Chunxuan Hua), not for a recommendation. The
// whole message must be just that question - "... herbs for my back?" is
// still gated.
const PRESCRIBER_QUESTION_RE =
  /^\s*(who|which (doctor|practitioner)|(can|does|do|will) (dr\.?|doctor)\s*[\w.]+(\s+[\w.]+)?)\b[^?]{0,20}\bprescribes?\b\s*(chinese\s+)?(herbs?|herbal( medicine)?|granules?)\s*\??\s*$/i;

function detectOutOfScope(message: string, clinic: ClinicContact | null): string | null {
  if (PRESCRIBER_QUESTION_RE.test(message)) return null;
  if (!HERB_OR_DIAGNOSIS_PATTERNS.some((re) => re.test(message))) return null;
  return buildOutOfScopeResponse(clinic, detectLanguage(message));
}

function contactLine(clinic: ClinicContact | null, language: SupportedLanguage): string {
  const parts: string[] = [];
  if (clinic?.phone) {
    parts.push(`📞 [${clinic.phone}](tel:+1${clinic.phone.replace(/\D/g, "")})`);
  }
  if (clinic?.email) parts.push(`📧 [${clinic.email}](mailto:${clinic.email})`);
  if (parts.length === 0) return "";
  const label = { en: "Contact us:", zh: "联系我们:", ko: "문의:" }[language];
  return `\n\n${label}\n${parts.join("\n")}`;
}

function buildOutOfScopeResponse(
  clinic: ClinicContact | null,
  language: SupportedLanguage
): string {
  const body = {
    en: "I can't recommend herbs, formulas or doses, or give a diagnosis - a licensed practitioner decides that after speaking with you. The clinic offers a **free online consultation** about herbal medicine with Dr. Chunxuan Hua as a first step, or an **in-person consultation** at the clinic, if you'd like to talk it through.",
    zh: "我无法推荐中药、药方或剂量,也不能做出诊断——需要由持牌医师在了解您的情况后决定。诊所提供 Chunxuan Hua 医师的**免费线上中药问诊**,也可以预约**到诊问诊**,先与医师沟通。",
    ko: "저는 한약, 처방, 용량을 추천하거나 진단을 내릴 수 없습니다. 면허를 가진 한의사가 상담 후 결정합니다. 첫 단계로 Dr. Chunxuan Hua의 **무료 온라인 한약 상담**이나 클리닉 **방문 상담**을 이용하실 수 있습니다.",
  }[language];
  return body + contactLine(clinic, language);
}

// Banned outcome-claim wording (CHCPBC advertising rules; CLAUDE.md). The
// prompt already forbids these - this is the backstop for when a model
// slips. "cure" is matched as a whole word so it doesn't catch "secure"
// (the KB mentions a "secure payment link").
const OUTCOME_CLAIM_PATTERNS: RegExp[] = [
  /\bcure[sd]?\b/i,
  /\bcuring\b/i,
  /\bguarantee[sd]?\b/i,
  /\b100\s?%\s+(effective|success|cure)/i,
  /治愈|治癒|根治|保证|保證|包好|药到病除|藥到病除/,
];

function screenReply(reply: string, clinic: ClinicContact | null): string | null {
  if (!OUTCOME_CLAIM_PATTERNS.some((re) => re.test(reply))) return null;
  const language = detectLanguage(reply);
  const body = {
    en: "I can't make promises about treatment results - every person is different, and a practitioner can speak to your situation after a consultation. You can start with an **in-person consultation** at the clinic, or, for herbal medicine, the **free online consultation**.",
    zh: "我无法对治疗效果做出任何承诺——每个人情况不同,需由医师在了解您的情况后说明。可以先预约**到诊问诊**;中药调理也可先预约**免费线上问诊**。",
    ko: "치료 결과를 약속드릴 수는 없습니다. 사람마다 다르며, 상담 후 한의사가 설명해 드릴 수 있습니다. 클리닉 **방문 상담**으로 시작하시거나, 한약은 **무료 온라인 상담**으로 시작해 보세요.",
  }[language];
  return body + contactLine(clinic, language);
}

export const tcmClinicSafetyPack: SafetyPack = {
  detectEscalation: clinicSafetyPack.detectEscalation,
  buildEscalationResponse: clinicSafetyPack.buildEscalationResponse,
  detectOutOfScope,
  screenReply,
};
