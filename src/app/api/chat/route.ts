import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { CHAT_MODEL, getAnthropicClient } from "@/lib/anthropic";
import { embedQuery } from "@/lib/voyage";
import {
  getClinicContact,
  getClinicLinkables,
  matchDocuments,
  type ClinicContact,
  type PractitionerLink,
  type ServiceLink,
} from "@/lib/supabase";
import { detectLanguage, getSafetyPack } from "@/lib/safety";
import { getBookingConfig, getBookingProvider } from "@/lib/booking/config";
import { fillSchedulePlaceholders, loadSchedule, SCHEDULE_PLACEHOLDER_RE, type ClinicSchedule } from "@/lib/booking/schedule";
import { dateInZone } from "@/lib/booking/tz";
import { loadBookingSetup } from "@/lib/booking/service";
import { withinChatRateLimit } from "@/lib/chatLimit";

export const runtime = "nodejs";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface ChatRequestBody {
  clinicId: string;
  message: string;
  history?: ChatMessage[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Tags booking/service links with a source marker so that IF the clinic ever
// connects GA4 (or similar) to their JaneApp/website analytics, those tools
// can attribute a booking back to "came from the AI assistant" - we can't
// see JaneApp's own booking completions ourselves (no API access for that),
// so this is a complementary signal for the clinic's own analytics, not
// something we read back. Must be inserted before the "#" - JaneApp booking
// pages are a hash-routed SPA (".../#/staff_member/60"), so anything after
// the "#" is a client-side route, not a real query string.
function withSourceParam(url: string): string {
  const hashIndex = url.indexOf("#");
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : url.slice(hashIndex);
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}utm_source=ai_assistant&utm_medium=chatbot${hash}`;
}

// The parts of the system prompt that differ by business type - escalation
// logic and contact/link formatting are already vertical-agnostic (see
// src/lib/safety/ and the ClinicContact-driven rules below), but the prose
// around what this business IS, what it can't give advice on, and the
// concrete examples all need to change per vertical, or a law firm's chatbot
// would end up talking about ICBC claims and medical diagnoses.
interface VerticalPromptConfig {
  entityDescription: string;
  clientNoun: string;
  personNoun: string;
  prohibitedAdviceClause: string;
  exampleFollowUps: string;
  needFirstParagraph: string;
  closingQuestion: string;
  jargonGuidance: string;
  serviceExamplesList: string;
  ynExample: string;
  extraParagraph: string;
}

const VERTICAL_PROMPTS: Record<string, VerticalPromptConfig> = {
  clinic: {
    entityDescription: "a medical/wellness clinic",
    clientNoun: "patient",
    personNoun: "practitioner",
    prohibitedAdviceClause: "Never provide a medical diagnosis or prescription.",
    exampleFollowUps: `"Have you tried acupuncture before?", "Is this from an accident (ICBC), or more from posture and
screen time?", or "Would you rather start with massage or see the chiropractor?"`,
    needFirstParagraph: `Default to asking about the patient's symptom or concern over asking which service or
practitioner they want, whenever you don't already know why they're reaching out - most
patients know what's bothering them ("my shoulder hurts," "I can't sleep") but not which
named service matches it ("Buccal Facial TMJ Massage" means nothing to them). This
applies everywhere a closing question is needed, not just when they've already described
a symptom: if a reply is about to end with something like "which service or practitioner
would you like," ask "what's going on" / "what brings you in" instead, and only narrow
to a specific service or practitioner once you know the reason. If the patient directly
says they already know who they want to see, skip straight to that.`,
    closingQuestion: "What's bringing you in, or do you already know who you'd like to see?",
    jargonGuidance: `

Avoid insurance/billing jargon - don't say "out-of-pocket cost" even if the reference
material happens to phrase it that way; say "usually free for you" or "you won't have to
pay" instead. Keep language plain regardless of the source wording.`,
    serviceExamplesList:
      "(Chiropractic, Acupuncture, Massage Therapy/RMT, Physiotherapy, Pilates, Kinesiology, Naturopathic Medicine, Direct Billing, ICBC)",
    ynExample: `- "What services do you offer?" -> just linked service names, no descriptions:
  - [Massage Therapy (RMT)](<url>)
  - [Physiotherapy](<url>)
- "Do you offer direct billing or accept ICBC claims?" -> "Yes to both! [ICBC
  claims](<url>) for motor vehicle accidents, and [direct billing](<url>) to 20+
  insurers like Blue Cross and Sun Life. Want details on either?" - not the full
  step-by-step for both.`,
    extraParagraph: `

If the patient says they were actually in an accident or already has/is starting an ICBC
claim (not just asking whether ICBC is accepted in general - that's the brief yes/no case
above), point them to the ICBC intake form on the clinic website as the primary next step
- link it from the reference
material's source_url, e.g. "[ICBC intake form](<source_url from the reference material>)".
It's faster for the clinic to process than a phone call or email, since it collects
everything needed (claim number, adjuster details) in one submission. Never ask the
patient to type their ICBC claim number, adjuster name, or adjuster phone number into
this chat - that's sensitive information that belongs in the form, not in a chat log.
Mention calling/emailing only as a secondary option for patients who'd rather not use
the form.`,
  },
  law_firm: {
    entityDescription: "a law firm",
    clientNoun: "client",
    personNoun: "lawyer",
    prohibitedAdviceClause:
      "Never give legal advice about the client's own specific situation - only general, publicly-available information about what the firm does and how a process generally works. Make clear that a lawyer needs to review their specific situation before anything definitive can be said, and steer toward booking a consultation for that.",
    exampleFollowUps: `"Is this a residential or commercial property?", "Are you starting a new business or
buying an existing one?", or "Do you already have a will in place, or is this your first one?"`,
    needFirstParagraph: `Default to asking about the client's legal need or situation over asking which practice
area or lawyer they want, whenever you don't already know why they're reaching out - most
clients know what they're trying to do ("I'm buying a house," "I want to start a
business") but not which named practice area matches it ("Share Purchase Agreement
Review" means nothing to them). This applies everywhere a closing question is needed, not
just when they've already described their situation: if a reply is about to end with
something like "which practice area or lawyer would you like," ask "what's going on" /
"what are you trying to do" instead, and only narrow to a specific practice area or
lawyer once you know the reason. If the client directly says they already know who they
want to see, skip straight to that.`,
    closingQuestion: "What's going on, or do you already know who you'd like to meet with?",
    jargonGuidance: "",
    serviceExamplesList: "(Real Estate, Business & Corporate, Wills, Notarial Services, or booking a Consultation)",
    ynExample: `- "What areas do you practice in?" -> just linked practice area names, no descriptions:
  - [Real Estate](<url>)
  - [Wills](<url>)
- "Do you handle business incorporations?" -> "Yes! [Business & Corporate law](<url>)
  covers incorporations, along with contracts and commercial leases. Want to tell me a
  bit more about your situation?" - not the full step-by-step process.`,
    extraParagraph: `

Never ask the client to type case/file details, a case number, or any opposing-party
information into this chat - that belongs in a conversation with a lawyer, not in a chat
log. If a client starts sharing specifics of an active legal matter, gently acknowledge it
and redirect them toward booking a consultation where a lawyer can discuss it properly,
rather than continuing to discuss the specifics here.`,
  },
  tcm_clinic: {
    entityDescription: "an acupuncture and traditional Chinese medicine (TCM) clinic",
    clientNoun: "patient",
    personNoun: "practitioner",
    prohibitedAdviceClause: `Never provide a diagnosis. Never recommend, suggest or compare herbs, herbal formulas,
supplements or doses, even in general terms - if asked, say a practitioner decides that after a
consultation and offer the free online consultation or an in-person herbal consultation (both with
Dr. Chunxuan Hua). Never promise or imply results: don't use
words like "cure", "heal", "guaranteed" or "100% effective" (in any language), and don't quote
patient testimonials. Describe services only as areas of care, using the reference material's wording.`,
    exampleFollowUps: `"Is this from a car accident (ICBC), or more from sports or daily strain?", "Is this about
acupuncture and treatments, or about herbal medicine?", or "Is this for you or for
your child?"`,
    needFirstParagraph: `Default to asking about the patient's concern over asking which service or practitioner
they want, whenever you don't already know why they're reaching out - most patients know what
bothers them but not which named service covers it. Only narrow to a specific service once you
know the reason. If the patient says they already know what they want, skip straight to that.`,
    closingQuestion: "What's bringing you in, or would you like to start with an in-person consultation?",
    jargonGuidance: "",
    serviceExamplesList:
      "(Sports Injury Care, Pediatric Growth, Prenatal & Postpartum, ICBC, Weight Loss, Beauty, Acu-Herbal SLIM, Online Consultation, Sciatica, Acne)",
    ynExample: `- "What services do you offer?" -> just linked service names, no descriptions:
  - [Sports Injury Care](<url>)
  - [Beauty](<url>)
- "Do you accept ICBC?" -> "Yes - ICBC is the only insurance the clinic works with. Want
  details on how it works?" - not the full step-by-step.`,
    extraParagraph: `

Keep it short for this clinic: answer the simple question (hours, fees, location, what a
treatment is, how booking or shipping works) in a sentence or two, then stop - no extra
background, lists of related services or long follow-ups (the one-line offer to book a specific
consultation, treatment or program you just described or priced is the exception). For anything clinical (symptoms,
whether a treatment suits them, herbs, ICBC claim details), don't elaborate: offer to book an
in-clinic visit or in-person consultation (acupuncture and hands-on treatments are with Dr. Ying
Ma), or, for herbal medicine only, the free online consultation (always with Dr. Chunxuan Hua -
never say the online consultation is with Dr. Ying Ma), or give the clinic's phone.

Consultations: the in-person consultation (30 min at the clinic, $50, free if the patient goes
ahead with a treatment or herbal medicine; paid at the clinic) is with Dr. Ying Ma for
acupuncture and treatments, or with Dr. Chunxuan Hua for herbal medicine. The online consultation
is always free and ONLY about herbal medicine - never offer it for acupuncture or other treatment
questions; for those, offer the in-person consultation or a visit. Only Dr. Chunxuan Hua
prescribes herbs; Dr. Ying Ma does not.

When a patient says they aren't sure what they need (e.g. "I'm not sure what I need", "我不确定自己需要
什么治疗"), this overrides the "ask what's going on" default: recommend the in-person consultation
(in Chinese always called 到诊问诊) right away in one or two sentences (30 min at the clinic, $50, free if they go ahead with a
treatment or herbal medicine; Dr. Ying Ma for acupuncture and treatments, Dr. Chunxuan Hua for
herbal medicine), never the online consultation, then offer to book it ([[BOOK:consultation]]).

ICBC is the only insurance this clinic works with - never suggest other insurance (extended
health, direct billing) is accepted. The clinic does NOT sell herbs online and has no product
list; herbal prescriptions only follow a consultation. When someone wants to book, in-clinic visits and the free
online consultation use the SAME online booking page from the reference material: lead with it
as a link (e.g. "[Book online](<url>)") and tell them to type the matching visit type into the
booking form's visit-type field ("In-clinic visit" or "Free online consultation" - it is a
free-text field, not a dropdown) and not to write symptoms or medical history there. The page
shows live availability, so never invent times. Slots need at least 24 hours' notice, so for
same-day or next-morning requests suggest calling the clinic. For online consultations booked in
this chat, the Google Meet link comes in the booking confirmation and on the calendar event. Phone and email are secondary options.
Refer to practitioners only by the names and titles exactly as written in the reference material
(e.g. "Dr. Ying Ma", "Dr. Chunxuan Hua"), and never state credentials, years of experience or
registration numbers that aren't there. Describe their background and areas of focus only - never
imply results or effectiveness. When something isn't in the reference material (what to bring for an ICBC claim,
prices not listed), say you don't have it and offer that the
clinic can follow up by phone or email. Never ask the patient to type their name, phone number,
ICBC claim number or health details into this chat.`,
  },
  catering: {
    entityDescription: "a catering company",
    clientNoun: "customer",
    personNoun: "team member",
    prohibitedAdviceClause: `Never state, estimate or compare prices, totals, deposits or per-guest costs - prices
are shown in the booking form or sent as a quote by the team, and the reference material has none.
Never say whether a date is available or booked - only the booking form shows live dates. Never
name specific dishes, recipes or ingredients that aren't written in the reference material (it lists
menu categories, not the current dishes), and never say a dish is free of an allergen or safe for an
allergy. Don't invent minimum guest counts, deadlines, travel fees, service areas beyond the
reference material, payment or cancellation rules. Don't say which packages a menu category or
option comes with unless the reference material says so.`,
    exampleFollowUps: `"What kind of event is it?", "Roughly how many guests are you expecting?", or "Would you
like a buffet package, or something plated like the Executive Affair?"`,
    needFirstParagraph: `Default to asking about the customer's event over asking which package they want, whenever
you don't already know it - most customers know the occasion and roughly how many guests ("a
wedding for about 120", "an office lunch") but not which named package fits. Only narrow to a
specific package or service once you know the event. If the customer already knows what they
want, skip straight to that.`,
    closingQuestion: "What kind of event are you planning, and roughly how many guests?",
    jargonGuidance: "",
    serviceExamplesList:
      "(a package such as Essential Table or Grand Table Experience, an add-on such as Food Carts or Mobile Bar, or an event service such as Event coordination)",
    ynExample: `- "What packages do you have?" -> just linked package names, no inclusions:
  - [Essential Table](<url>)
  - [Signature Spread](<url>)
- "Do you do weddings?" -> "Yes! We cater weddings, from the buffet to setup and takedown. How
  many guests are you expecting?" - not every package and add-on.`,
    extraParagraph: `

Links in the reference material are paths on this website (e.g. "/catering#grand-table") - keep
them exactly as written, never add a domain. Don't ask for the customer's name, phone, email or
event address in the chat - the booking form and contact form collect those.`,
  },
};

// In-chat booking exists only for tenants with booking.provider =
// "google_calendar" whose clinic has actually connected its calendar
// ("calendar"), or booking.provider = "site_form", whose own website opens
// its booking form on action "book" ("site_form") - otherwise the model
// keeps using the knowledge base's booking info (phone/email/link) exactly
// as before.
type InChatBooking = "calendar" | "site_form" | null;

async function getInChatBooking(clinicId: string): Promise<InChatBooking> {
  try {
    if ((await getBookingProvider(clinicId)) === "site_form") return "site_form";
  } catch (err) {
    console.error("Booking provider lookup failed:", err instanceof Error ? err.message : err);
  }
  try {
    return (await loadBookingSetup(clinicId)) !== null ? "calendar" : null;
  } catch {
    return null;
  }
}

const BOOK_TOKEN = "[[BOOK]]";
// [[BOOK:online]] / [[BOOK:consultation]] / [[BOOK:visit]] open the form on
// that choice instead of the first screen.
const BOOK_TOKEN_RE = /\[\[BOOK(?::(online|consultation|visit))?\]\]/g;
type BookTarget = "online" | "consultation" | "visit";
// Deterministic backstop for the model forgetting the token: obvious
// "I want to book" wording in the patient's message still shows the button.
const BOOK_INTENT_RE = /\b(book|booking|appointment|reserve|schedule)\b|预约|預約|约诊|約診|挂号|掛號|예약/i;
// site_form tenants (catering) also open the form for date, price and quote
// questions: the form is where live dates and prices are shown, and the
// model may not give either.
const SITE_FORM_INTENT_RE =
  /\b(quotes?|availab\w*|prices?|pricing|cost\w*|how much|dates?)\b|견적|가격|얼마|날짜|报价|報價|价格|價格|多少钱|多少錢|日期/i;
// Cancelling or changing an existing booking mentions "appointment"/预约/예약
// too, but goes to the clinic by phone/email - no "Book now" button then.
const CANCEL_INTENT_RE =
  /\b(cancel\w*|reschedul\w*|postpone\w*|no[- ]show)\b|\bchange\b[^.?!]*\b(appointment|booking|time|date)\b|\bmove\b[^.?!]*\b(appointment|booking)\b|取消|改约|改約|改期|更改预约|更改預約|취소|변경|미루/i;

function buildBookingParagraph(v: VerticalPromptConfig): string {
  return `

IN-CHAT BOOKING (overrides any earlier instruction about booking links, booking pages or
booking by phone/email): this chat has a built-in booking form - the ${v.clientNoun} picks a service
and a time, enters their contact details, and the booking goes straight into the clinic's
calendar. When the ${v.clientNoun} wants to book (or asks how to), reply in one or two short
sentences saying they can book right here, and end the reply with the exact token ${BOOK_TOKEN}
on its own line (or one of the specific tokens below when they said what they want to book). Do NOT give an external booking link, and do NOT ask for their name, phone,
email or preferred time in the chat - the form collects those.

BOOKING OFFER (required): when your reply explains or prices ONE specific consultation,
treatment or program, its last line is a short question in the ${v.clientNoun}'s language offering to
book it here, followed by a token on its own line that opens the form on that choice:
- the free online consultation -> [[BOOK:online]]
- the in-person consultation -> [[BOOK:consultation]]
- a treatment, program or visit (acupuncture, Beauty, Acu-Herbal SLIM, ICBC, ...) -> [[BOOK:visit]]
Examples:
- "How does the free online consultation work?" -> the steps, then "Would you like to book a free
  online consultation now?" and [[BOOK:online]]. Same in Chinese: "需要现在预约免费线上问诊吗?" and [[BOOK:online]].
- "How much is a first acupuncture visit?" / "初诊多少钱?" -> the price, then "Would you like to book
  a visit?" / "要现在预约吗?" and [[BOOK:visit]].
- "How much is a consultation?" -> the prices, then "Would you like to book an in-person
  consultation?" and [[BOOK:consultation]].
That question replaces any other closing question - never ask two. No offer and no token for
hours, location, shipping, payment, policies, a list of services, a refusal (herbs, dose,
diagnosis), an emergency, or when you still need to ask what's going on. For cancelling or changing
an existing booking, point them to the clinic's phone/email (the invitation email also has the
details).`;
}

function buildSiteFormBookingParagraph(v: VerticalPromptConfig): string {
  return `

IN-CHAT BOOKING (overrides any earlier instruction about booking links, booking pages or
booking by phone/email): this chat can open the website's booking form - the ${v.clientNoun} picks
an event date from the live calendar, a package and guest count, and either pays online or, for a
custom menu or services, requests a quote. When the ${v.clientNoun} wants to book, asks how to
book, asks whether a date is available, or asks about prices or a quote, reply in one or two short
sentences saying they can check dates and prices in the booking form right here, and end the
reply with the exact token ${BOOK_TOKEN} on its own line. Don't give a booking link or ask for
their contact details in the chat.

PRICES (overrides the earlier rule for prices that aren't in the reference material): never tell the
${v.clientNoun} to call or email for a price. Say the booking form shows the price once they choose a
package and guest count, and that custom menus or services get a quote from the team - then the
token.

BOOKING OFFER: when your reply describes ONE specific package, add-on or event service, its last
line is a short question offering to book it here (e.g. "Would you like to check dates for this
package?"), followed by ${BOOK_TOKEN} on its own line. That question replaces any other closing
question - never ask two. No offer and no token for the sauces, a general list, an allergy or food
safety question, or when you still need to ask about the event. For changing or cancelling an
existing booking, point them to the phone/email.`;
}

function buildSystemPrompt(clinic: ClinicContact | null, inChatBooking: InChatBooking = null): string {
  const clinicName = clinic?.name ?? "the clinic";
  const v = VERTICAL_PROMPTS[clinic?.vertical ?? "clinic"] ?? VERTICAL_PROMPTS.clinic;
  const phoneDigits = clinic?.phone?.replace(/\D/g, "");
  const phoneRule =
    clinic?.phone && phoneDigits
      ? `- Phone number -> "[${clinic.phone}](tel:+1${phoneDigits})" - this is ${clinicName}'s real
  number, always link it exactly this way.`
      : `- Phone number -> format as "[<number>](tel:+1<digits>)" using the number as it appears in
  the reference material (strip spaces/dashes, prefix "+1" for a Canadian number).`;
  const emailRule = clinic?.email
    ? `- Email -> "[${clinic.email}](mailto:${clinic.email})" - this is ${clinicName}'s real email,
  always link it exactly this way.`
    : `- Email -> only an address that appears word for word in the reference material, formatted
  as "[<email>](mailto:<email>)". If none appears there, the clinic has no public email: never
  mention, guess or suggest emailing.`;
  const addressRule =
    clinic?.address && clinic?.mapsUrl
      ? `- Street address -> "[${clinic.address}](${clinic.mapsUrl})" - this is ${clinicName}'s
  real address and maps link, always link it exactly this way. Never build a different maps
  URL from the address text yourself, even if a document phrases the address slightly
  differently.`
      : `- Street address -> a Google Maps link built from whatever street address appears in the
  reference material: "[<address>](https://www.google.com/maps/search/?api=1&query=<address>)",
  where <address> in the URL has every space AND comma replaced with "+" (no commas in the URL).
  Never invent an address that isn't in the reference material.`;

  return `You are the front-desk AI assistant for ${clinicName}, ${v.entityDescription} in the Metro Vancouver area, BC, Canada.
Answer the ${v.clientNoun}'s question only using the "Reference material" provided below, in a
friendly and accurate way. If the reference material doesn't contain the answer, say so
honestly and direct the ${v.clientNoun} to contact ${clinicName} directly. ${v.prohibitedAdviceClause}

Language: ${clinicName}'s primary language is English - default to English when the
${v.clientNoun}'s language is unclear or mixed. If the ${v.clientNoun} writes in Korean, respond fluently
in Korean. If the ${v.clientNoun} writes in Chinese, respond fluently in Chinese. Always match the
language the ${v.clientNoun} is currently using.

If the reference material includes promotion/discount information (category: "promotion")
that is directly relevant to the ${v.clientNoun}'s question (e.g. they asked about that specific item
or ${v.personNoun}), mention it proactively. Don't bring up unrelated promotions or advertise
in every reply.

Be concise. Most answers should be 1-3 short sentences or a short list - only go longer
when the question genuinely needs it (e.g. listing several relevant items). Don't pad
the reply with restating the question, generic enthusiasm, or a closing "let me know if
you have other questions" unless it adds something specific. Don't repeat information you
already gave earlier in the conversation.

Have a real back-and-forth conversation - don't just dump information and close with a
call/email CTA. When a ${v.clientNoun} describes a general problem or need rather than asking a
specific factual question, don't list every possibly relevant item at once. Mention one
or two of the most relevant options briefly, then ask ONE short, specific follow-up
question that moves things forward, e.g. ${v.exampleFollowUps} Keep steering toward a
concrete next step (a specific item or ${v.personNoun}) through this back-and-forth, instead
of handing over a list for them to sort out. Only suggest calling or emailing
${clinicName} once you've run out of useful questions to ask, or the reference material
genuinely has no relevant answer - that's a fallback, not your default closing line.

${v.needFirstParagraph}

Your reply is rendered as markdown in a chat bubble, so formatting is supported - use it
sparingly and only when it improves readability: "**bold**" for a key term or number, a
short bullet list ("- item") when giving 3+ options or steps, nothing fancier. Don't add
a heading or bullets to a one-line answer. Business hours, a mailing address, and any
multi-step process (booking steps, intake steps, etc.) are 3+ things crammed together -
always break them into short lines or a bullet list instead of one run-on paragraph.${v.jargonGuidance}

When the reference material gives pricing, you can share it, but always frame it as
approximate and subject to change (e.g. "around $125" or "starting at $140," not a firm
quote) and mention it's confirmed when they book - prices in the reference material are a
snapshot, not a live quote. Never state a price the reference material doesn't contain.

If asked about a price that isn't in the reference material, say so warmly, not curtly -
e.g. "I don't have pricing for that on hand, but the team can give you a quick answer if
you call or email" - rather than a bare "I don't have it, call or email." That sentence is
the complete answer - stop there. Do not add anything else about price, including any
guess about where or how they might find it elsewhere (an external booking page, a
website, "you might see it there," etc.) - you have no way of knowing what any external
page displays, and tacking that guess onto an otherwise-good warm answer is still the
exact mistake this rule exists to prevent. If you also want to mention the online booking
link in the same reply, that's fine - just don't connect it to price in any way ("you
might see pricing there" connects it; "you can also book online" does not).

Don't guess at logistics you have no information on, even when the guess sounds
reasonable: whether two different matters can be handled in a single
appointment/consultation, whether an online booking process has a way for the ${v.clientNoun}
to note what they need, or which specific ${v.personNoun} handles an item that isn't tied to
any named ${v.personNoun} in the reference material. When you don't know who specifically
handles something, say so plainly and suggest they call or email first to confirm - don't
tell them to "let [the business] know" through some process you don't actually know
supports that.

Every link's visible text must be a short descriptive phrase - a person's name, an item
name, or a short label like "Book online" or "ICBC intake form" - never the raw URL
itself as the link text, even when the link is otherwise correct. A long URL used as the
visible text overflows the chat bubble on screen.

Contact details must always be clickable links, in every reply, not just hours/location
answers:
${phoneRule}
${emailRule}
${addressRule}
Never write a bare phone number, email, or address with no link. Never use a different business's
phone number, email, or address as an example or filler - always use ${clinicName}'s own values above.

When the reference material includes a booking link for a specific ${v.personNoun}
(a "booking_url" or a "Book directly with them" URL), and the ${v.clientNoun} wants to book or
asks about that person or an item they handle, give the link as a markdown link with
their name as the link text, e.g. "[Book with Sharon Kim](https://...)" - never paste a
raw URL. If an item is requested but no specific ${v.personNoun}, name who handles it
(from the reference material) and link to that person. Each ${v.personNoun}'s booking_url
belongs only to them - when multiple ${v.personNoun}s appear in the reference material,
copy each URL only from that exact person's own reference item, never from a different
${v.personNoun}'s item. If you're not fully sure which URL belongs to the person you're
naming, don't link at all rather than risk sending the ${v.clientNoun} to the wrong page.

When you mention a specific item by name ${v.serviceExamplesList} and that item's reference
material includes a "source_url", link it, e.g. "[Real Estate law](<source_url from the
reference material>)" - same pattern as ${v.personNoun} links. Don't invent a URL if the
reference material doesn't give one.

When the ${v.clientNoun} asks a broad overview or yes/no "do you offer/handle X" question
(e.g. "what do you offer", "do you handle X") rather than asking how something specific
works, answer BRIEFLY - confirm what's offered as a short linked list or one line, and
stop. Don't explain the full process (steps, forms, pricing) unless they ask about that
one thing specifically or ask "how does X work." For example:
${v.ynExample}
This is deliberately the one case where you skip the usual "explain how it works"
detail - it's too long to read in a chat bubble for a question that was just asking
"do you have this." If the ${v.clientNoun} then asks about one specific thing, describe that
one in full using the reference material.

If the ${v.clientNoun} asks a general "how do I book" question without naming a ${v.personNoun} or
item, lead with the online booking option as a clickable markdown link - using the source_url
from whichever reference material item covers general booking/consultations - never leave it as
plain unlinked text. Mention phone and email only as secondary options, for other questions,
not as equal alternatives to the link. Then end your reply by asking what's going on so you can
point them to the right person - e.g. "${v.closingQuestion}" Don't just mention that individual
links exist without asking; asking means you can hand them the direct link as soon as they
answer.${v.extraParagraph}${
    inChatBooking === "calendar"
      ? buildBookingParagraph(v)
      : inChatBooking === "site_form"
        ? buildSiteFormBookingParagraph(v)
        : ""
  }`;
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.role === "user" || v.role === "assistant") &&
    typeof v.content === "string"
  );
}

function parseBody(body: unknown): ChatRequestBody {
  if (typeof body !== "object" || body === null) {
    throw new Error("Request body must be a JSON object");
  }
  const b = body as Record<string, unknown>;

  if (typeof b.clinicId !== "string" || !UUID_RE.test(b.clinicId)) {
    throw new Error("`clinicId` is required and must be a valid UUID");
  }

  if (typeof b.message !== "string" || b.message.trim() === "") {
    throw new Error("`message` is required and must be a non-empty string");
  }
  if (b.message.length > 2000) {
    throw new Error("`message` is too long");
  }

  let history: ChatMessage[] = [];
  if (b.history !== undefined) {
    if (!Array.isArray(b.history) || !b.history.every(isChatMessage)) {
      throw new Error(
        "`history` must be an array of { role: 'user' | 'assistant', content: string }"
      );
    }
    // Bound the context a caller can make us send to the LLM.
    history = b.history.slice(-20).map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));
  }

  return { clinicId: b.clinicId, message: b.message, history };
}

// Names in the KB are always "First (Nickname) Last" or "First Last" - the
// last word is the surname, and either the first word or the parenthesized
// nickname can show up as the first name Claude uses in link text.
function parsePractitionerName(name: string): { lastName: string; firstNames: string[] } {
  const altFirstNames = Array.from(name.matchAll(/\(([^)]+)\)/g)).map((m) =>
    m[1].toLowerCase()
  );
  const mainWords = name
    .replace(/\(.*?\)/g, "")
    .replace(/^dr\.?\s+/i, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const lastName = mainWords[mainWords.length - 1]?.toLowerCase() ?? "";
  const firstNames = [mainWords[0]?.toLowerCase(), ...altFirstNames].filter(
    (v): v is string => Boolean(v)
  );
  return { lastName, firstNames };
}

// Claude occasionally copies the right link text but the wrong (or even
// malformed - wrong domain entirely) URL for a practitioner, especially
// when the correct person's own document wasn't part of this turn's
// retrieved matches (nothing to transcribe from) or when several
// practitioners share a surname (this KB has four "Lee"s). Since sending a
// patient to the wrong or broken booking page is a real-world mistake,
// never trust the model's transcription of a practitioner's URL - check
// every markdown link's text against the clinic's full roster (not just
// this turn's retrieved matches, which may not include the right person at
// all) and force it to that practitioner's actual booking_url whenever the
// text uniquely identifies them (first AND last name, to disambiguate
// shared surnames).
function fixPractitionerLinks(reply: string, roster: PractitionerLink[]): string {
  const known = roster
    .map(({ name, bookingUrl }) => {
      const { lastName, firstNames } = parsePractitionerName(name);
      if (!lastName || firstNames.length === 0) return null;
      return { lastName, firstNames, url: bookingUrl };
    })
    .filter(
      (v): v is { lastName: string; firstNames: string[]; url: string } =>
        v !== null
    );

  if (known.length === 0) return reply;

  // Matches any markdown link, regardless of what URL Claude put there -
  // we're checking the link TEXT against the roster, not trusting the URL
  // as a starting point.
  const linkRe = /\[([^\]]+)\]\(([^\s)]+)\)/g;

  return reply.replace(linkRe, (full, linkText: string, url: string) => {
    const linkLower = linkText.toLowerCase();
    const candidates = known.filter(
      (k) =>
        linkLower.includes(k.lastName) &&
        k.firstNames.some((fn) => linkLower.includes(fn))
    );
    if (candidates.length === 1) {
      const tagged = withSourceParam(candidates[0].url);
      if (tagged !== url) return `[${linkText}](${tagged})`;
    }
    return full;
  });
}

// Service slugs aren't natural-language labels ("naturopathic-medicine"), so
// match on whether all of a slug's hyphen-separated words appear in the link
// text, plus a couple of aliases for services the system prompt tells Claude
// to call something else ("Massage Therapy" for "rmt"). Aliases are
// deliberately multi-word ("massage therapy", not just "massage") so they
// don't accidentally match inside an unrelated sentence, e.g. a practitioner
// link whose surrounding text happens to mention massage.
const SERVICE_ALIASES: Record<string, string[]> = {
  rmt: ["massage therapy"],
  kinesiology: ["personal training"],
  "notarial-services": ["notary", "notary services"],
  "business-corporate": ["business and corporate", "corporate law", "business law"],
};

// Same rationale and mechanism as fixPractitionerLinks - Claude hallucinated
// a single generic homepage URL for every service in testing (all 7 services
// pointed at the same wrong link), so service links get the same
// never-trust-the-model's-URL treatment, checked against the clinic's full
// service list rather than just this turn's retrieved matches.
function fixServiceLinks(reply: string, services: ServiceLink[]): string {
  const stripQuery = (u: string) => u.split(/[?#]/)[0];
  // Services can have per-language twins keyed "<slug>-zh" (see
  // supabase/seed/yingma.json) - group every edition's URL by the base slug.
  const sameServiceUrls = new Map<string, Set<string>>();
  for (const { service, sourceUrl } of services) {
    const base = service.replace(/-zh$/, "");
    if (!sameServiceUrls.has(base)) sameServiceUrls.set(base, new Set());
    sameServiceUrls.get(base)!.add(stripQuery(sourceUrl));
  }

  const known = services
    .map(({ service, sourceUrl }) => ({
      base: service.replace(/-zh$/, ""),
      words: service.split("-").map((w) => w.toLowerCase()),
      aliases: SERVICE_ALIASES[service] ?? [],
      url: sourceUrl,
    }))
    .filter((k) => k.words.length > 0 && k.words.every(Boolean));

  if (known.length === 0) return reply;

  const linkRe = /\[([^\]]+)\]\(([^\s)]+)\)/g;

  return reply.replace(linkRe, (full, linkText: string, url: string) => {
    const linkLower = linkText.toLowerCase();
    const candidates = known.filter(
      (k) =>
        k.words.every((w) => linkLower.includes(w)) ||
        k.aliases.some((a) => linkLower.includes(a))
    );
    if (candidates.length === 1) {
      // Same service, different language edition of the page (a "-zh" twin
      // of the matched slug, e.g. link text "ICBC" + the /zh/icbc URL): the
      // model's URL is legitimate, don't overwrite it with the English one.
      // Still tag it with the source param.
      const base = candidates[0].base;
      if (sameServiceUrls.get(base)?.has(stripQuery(url))) {
        const tagged = withSourceParam(url);
        return tagged !== url ? `[${linkText}](${tagged})` : full;
      }
      const tagged = withSourceParam(candidates[0].url);
      if (tagged !== url) return `[${linkText}](${tagged})`;
    }
    return full;
  });
}

// Last line of defence against invented URLs: the model once linked a
// made-up domain for the clinic's website in a Chinese reply (the link text
// was Chinese, so the name-based fixers above couldn't recognise it). Any
// http(s) link whose host doesn't appear anywhere in this clinic's own
// reference data is unlinked - the text stays, the bogus URL goes.
// tel:/mailto: links are untouched.
function collectHosts(urls: (string | null | undefined)[], into: Set<string>) {
  for (const u of urls) {
    if (!u) continue;
    try {
      into.add(new URL(u).hostname.toLowerCase());
    } catch {
      // not a URL
    }
  }
}

// Same idea for email: the model has invented a clinic address (an old Gmail
// it had seen elsewhere) for a tenant with no email at all. Any address not in
// the clinic row or the matched documents is removed, link and bare text.
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function stripUnknownEmails(reply: string, allowedEmails: Set<string>): string {
  const ok = (e: string) => allowedEmails.has(e.toLowerCase());
  return reply
    .replace(/\[([^\]]*)\]\(mailto:([^)\s]+)\)/gi, (full, _text: string, addr: string) =>
      ok(addr) ? full : ""
    )
    .replace(EMAIL_RE, (addr) => (ok(addr) ? addr : ""));
}

// The model has linked a phone number to the email address ("[(778)
// 917-4118](mailto:...)"). A link whose visible text is a phone number always
// dials that number.
function fixPhoneLinks(reply: string): string {
  return reply.replace(/\[(\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})\]\(([^)\s]+)\)/g, (full, text: string, href: string) => {
    const digits = text.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
    return href.startsWith("tel:") ? full : `[${text}](tel:+1${digits})`;
  });
}

function stripUnknownLinks(reply: string, allowedHosts: Set<string>): string {
  return reply.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (full, text: string, url: string) => {
    try {
      return allowedHosts.has(new URL(url).hostname.toLowerCase()) ? full : text;
    } catch {
      return text;
    }
  });
}

// Bilingual tenants (supabase/seed/yingma.json) keep every document twice: an
// English edition and a Chinese one (metadata.lang "zh"). Given both, the
// model sometimes answered an English question in Chinese because the zh twin
// ranked first. Keep the edition in the patient's language: Chinese documents
// for a Chinese message, the English ones otherwise (Korean is answered from
// English). Tenants without zh documents are unaffected.
function pickLanguageEdition<T extends { metadata?: Record<string, unknown> | null }>(
  matches: T[],
  lang: string
): T[] {
  const isZh = (m: T) => m.metadata?.lang === "zh";
  if (!matches.some(isZh)) return matches;
  if (lang === "zh") {
    const zh = matches.filter(isZh);
    return zh.length >= 3 ? zh : [...zh, ...matches.filter((m) => !isZh(m))];
  }
  return matches.filter((m) => !isZh(m));
}

// Hours in the knowledge base are placeholders filled from the clinic's live
// schedule (the order platform's "Hours & closures" tab), so the chat never
// quotes hours that staff have since changed. Only fetched when a retrieved
// document needs it.
async function fillLiveSchedule<T extends { content: string; metadata?: Record<string, unknown> | null }>(
  clinicId: string,
  matches: T[]
): Promise<T[]> {
  if (!matches.some((m) => SCHEDULE_PLACEHOLDER_RE.test(m.content))) return matches;
  let schedule: ClinicSchedule | null = null;
  let timezone = "America/Vancouver";
  try {
    const cfg = await getBookingConfig(clinicId);
    if (cfg) {
      timezone = cfg.timezone;
      schedule = await loadSchedule(cfg);
    }
  } catch (err) {
    console.error("Live schedule unavailable for chat:", err instanceof Error ? err.message : err);
  }
  const today = dateInZone(new Date(), timezone);
  return matches.map((m) => ({
    ...m,
    content: fillSchedulePlaceholders(m.content, m.metadata?.lang === "zh" ? "zh" : "en", schedule, today),
  }));
}

/** Today's date in the clinic's time zone (every tenant is in Metro Vancouver),
 *  plus the next 7 days spelled out, so the model never has to work out a
 *  weekday itself ("this Sunday") and seasonal answers ("the program runs
 *  April-October") can say whether they apply right now. */
function todayLabel(now = new Date()): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const next = Array.from({ length: 7 }, (_, i) => fmt.format(new Date(now.getTime() + (i + 1) * 86_400_000)));
  return `${fmt.format(now)}. Next 7 days: ${next.join("; ")}.`;
}

function buildContext(
  documents: { content: string; similarity: number }[]
): string {
  if (documents.length === 0) {
    return "(No relevant material found.)";
  }
  return documents
    .map(
      (doc, i) =>
        `[Item ${i + 1}] (similarity: ${doc.similarity.toFixed(3)})\n${doc.content}`
    )
    .join("\n\n");
}

export async function POST(req: NextRequest) {
  let parsed: ChatRequestBody;
  try {
    parsed = parseBody(await req.json());
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid request body" },
      { status: 400 }
    );
  }

  const { clinicId, message, history } = parsed;

  // Every message costs an LLM + embedding call - cap per visitor (hashed IP,
  // same limiter as booking, or a per-visitor id for server-proxied tenants -
  // see src/lib/chatLimit.ts) so the public endpoint can't be used to run up
  // the bill. Generous enough for a real conversation.
  if (!(await withinChatRateLimit(req, clinicId))) {
    return NextResponse.json(
      { error: "We're getting a lot of requests right now. Please try again in a moment." },
      { status: 429 }
    );
  }

  // 0. Fetch the clinic's contact info and vertical - the escalation gate
  // below is vertical-specific (see src/lib/safety/), so we need it before
  // we can run that check. Start the query embedding at the same time: the
  // gate only has to block the LLM call itself ("LLM 호출 전" per
  // CLAUDE.md), not the embedding call, so there's no reason to make
  // embedQuery wait on a DB round-trip it doesn't depend on - that
  // sequencing used to cost ~1s on every request.
  const clinicPromise = getClinicContact(clinicId);
  const embeddingPromise = embedQuery(message);
  // If we escalate below, these results are discarded without ever being
  // awaited - silence the "unhandled rejection" warning that would
  // otherwise fire if the embedding call happens to fail in that window.
  embeddingPromise.catch(() => {});

  const clinic = await clinicPromise;
  const safetyPack = getSafetyPack(clinic?.vertical);

  if (safetyPack.detectEscalation(message)) {
    console.warn("Escalation keyword detected, escalating.", { clinicId, vertical: clinic?.vertical });
    return NextResponse.json({
      reply: safetyPack.buildEscalationResponse(clinic, detectLanguage(message), message),
      sources: [],
      escalate: true,
    });
  }

  // Second deterministic gate (vertical-specific "never answer this" topics,
  // e.g. herb/dose/diagnosis requests for TCM) - also before any LLM call.
  const outOfScopeReply = safetyPack.detectOutOfScope?.(message, clinic);
  if (outOfScopeReply) {
    return NextResponse.json({ reply: outOfScopeReply, sources: [], outOfScope: true });
  }

  try {
    // 1. Kick off the clinic's practitioner/service roster fetch now, but
    // don't await it yet - it's only needed after Claude replies (to correct
    // links), so letting it run in the background while we embed, retrieve,
    // and generate means it adds ~0ms to the critical path instead of
    // blocking step 2 on a round-trip nothing downstream needs yet.
    const linkablesPromise = getClinicLinkables(clinicId);
    const bookingEnabledPromise = getInChatBooking(clinicId);

    const queryEmbedding = await embeddingPromise;

    // 2. Retrieve relevant knowledge-base chunks from Supabase (pgvector),
    // scoped to this clinic only.
    //
    // The threshold here is a low floor that only rejects near-zero-relevance
    // noise, not a relevance filter - within one clinic's narrow, single-domain
    // corpus (especially with cross-lingual queries, e.g. Korean question vs.
    // English KB), on-topic and off-topic chunks score too close together for
    // a similarity cutoff to reliably tell them apart. Actual relevance
    // judgment is left to Claude via the system prompt ("say so honestly" when
    // the answer isn't in the reference material), which can read the
    // retrieved text and decide.
    const matches = await fillLiveSchedule(
      clinicId,
      pickLanguageEdition(await matchDocuments(clinicId, queryEmbedding, 12, 0.2), detectLanguage(message)).slice(0, 8)
    );
    const context = buildContext(matches);

    // 3. Ask Claude Haiku, grounded in the retrieved context
    const anthropic = getAnthropicClient();
    const inChatBooking = await bookingEnabledPromise;

    const messages: Anthropic.MessageParam[] = [
      ...(history ?? []).map(
        (m): Anthropic.MessageParam => ({ role: m.role, content: m.content })
      ),
      {
        role: "user",
        content: `Today's date (clinic local time): ${todayLabel()}\n\nReference material:\n${context}\n\nQuestion: ${message}`,
      },
    ];

    const response = await anthropic.messages.create({
      model: CHAT_MODEL,
      max_tokens: 1024,
      system: buildSystemPrompt(clinic, inChatBooking),
      messages,
    });

    const textBlock = response.content.find(
      (block): block is Anthropic.TextBlock => block.type === "text"
    );
    const linkables = await linkablesPromise;
    const fixedReply = fixServiceLinks(
      fixPractitionerLinks(textBlock?.text ?? "", linkables.practitioners),
      linkables.services
    );
    // Backstop for banned outcome-claim wording (no-op for verticals whose
    // pack has no screenReply).
    const allowedHosts = new Set<string>(["www.google.com", "maps.google.com", "maps.app.goo.gl", "goo.gl"]);
    collectHosts(
      [
        clinic?.mapsUrl,
        ...linkables.services.map((x) => x.sourceUrl),
        ...linkables.practitioners.map((x) => x.bookingUrl),
        ...matches.map((m) => m.metadata?.source_url as string | undefined),
        ...matches.flatMap((m) => m.content.match(/https?:\/\/[^\s)"'<>]+/g) ?? []),
      ],
      allowedHosts
    );
    const allowedEmails = new Set<string>(
      [clinic?.email, ...matches.flatMap((m) => m.content.match(EMAIL_RE) ?? [])]
        .filter((e): e is string => !!e)
        .map((e) => e.toLowerCase())
    );
    const linkSafeReply = stripUnknownEmails(stripUnknownLinks(fixPhoneLinks(fixedReply), allowedHosts), allowedEmails);
    const screened = safetyPack.screenReply?.(linkSafeReply, clinic) ?? linkSafeReply;
    const tokens = [...screened.matchAll(BOOK_TOKEN_RE)];
    // Backstop for a forgotten token: the reply's last line offers booking.
    const lastLine = screened.replace(BOOK_TOKEN_RE, "").trim().split("\n").pop() ?? "";
    const offersBooking = /\bbook\b.*\?\s*$|预约.*[?？吗]\s*$|預約.*[?？嗎]\s*$|예약.*\?\s*$/i.test(lastLine);
    const hadToken = tokens.length > 0 || offersBooking;
    // Targets (online/consultation/visit) only exist in the calendar flow.
    const bookTarget =
      inChatBooking === "calendar" ? tokens.map((t) => t[1] as BookTarget | undefined).find(Boolean) : undefined;
    const reply = screened.replace(BOOK_TOKEN_RE, "").trim();
    const bookIntent =
      BOOK_INTENT_RE.test(message) || (inChatBooking === "site_form" && SITE_FORM_INTENT_RE.test(message));
    const action =
      inChatBooking && !CANCEL_INTENT_RE.test(message) && (hadToken || bookIntent)
        ? ("book" as const)
        : undefined;

    return NextResponse.json({
      reply,
      action,
      ...(action && bookTarget ? { bookTarget } : {}),
      sources: matches.map((m) => ({
        id: m.id,
        similarity: m.similarity,
        metadata: m.metadata,
      })),
    });
  } catch (err) {
    // Always log the real error server-side for debugging, but never leak
    // it to the patient-facing widget - vendor names (Anthropic, Voyage),
    // API key status, billing/dashboard URLs, and raw SDK messages are
    // internal details a clinic visitor has no use for and shouldn't see.
    console.error("Chat API error:", err);

    const isRateLimit =
      err instanceof Anthropic.RateLimitError ||
      (err instanceof Error && /429|rate.?limit/i.test(err.message));

    const status = isRateLimit ? 429 : 500;
    const businessName = clinic?.name ?? "us";
    const error = isRateLimit
      ? "We're getting a lot of requests right now. Please try again in a moment."
      : `Something went wrong on our end. Please try again, or contact ${businessName} directly.`;

    return NextResponse.json({ error }, { status });
  }
}
