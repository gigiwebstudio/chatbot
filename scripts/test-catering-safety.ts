// Unit tests for the catering safety pack (no network, no DB).
//   npm run test:catering
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSafetyPack } from "../src/lib/safety";
import type { ClinicContact } from "../src/lib/supabase";

const pack = getSafetyPack("catering");
const dales: ClinicContact = {
  name: "Dale's Food Products & Catering",
  phone: "(778) 917-4118",
  email: "dales.foodproducts@gmail.com",
  vertical: "catering",
  address: null,
  mapsUrl: null,
};

test("allergy and food safety questions go to staff", () => {
  for (const m of [
    "Is the lechon gluten free?",
    "My daughter has a peanut allergy, can you cater?",
    "Do any dishes have nuts?",
    "Are you able to do a nut-free menu?",
    "Is the adobo sauce made with soy?",
    "One guest is celiac",
    "Can you avoid cross-contamination with shellfish?",
    "We got sick after the party last week",
    "땅콩 알레르기 있는 손님이 있어요",
    "글루텐 프리 메뉴 있나요?",
    "我对花生过敏",
  ]) {
    assert.equal(pack.detectEscalation(m), true, m);
    const reply = pack.buildEscalationResponse(dales, "en", m);
    assert.doesNotMatch(reply, /911/, m);
    assert.match(reply, /tel:\+17789174118/, m);
  }
});

test("an allergic reaction happening now gets the 911 message", () => {
  const m = "A guest is having an allergic reaction and can't breathe";
  assert.equal(pack.detectEscalation(m), true);
  assert.match(pack.buildEscalationResponse(dales, "en", m), /911/);
});

test("ordinary catering questions are not escalated", () => {
  for (const m of [
    "What packages do you have?",
    "Do you cater weddings?",
    "Do you have vegetarian dishes?",
    "What's in the Grand Table Experience?",
    "Can I get a donut wall?",
    "What's the nutrition like?",
    "Do you sell the garlic sauce?",
    "Is there a fish option?",
    "결혼식 케이터링 하나요?",
  ]) {
    assert.equal(pack.detectEscalation(m), false, m);
  }
});

test("invented prices are replaced and open the booking form", () => {
  for (const r of [
    "The Essential Table is around $35 per guest.",
    "That's about 40 dollars a head.",
    "1인당 35달러 정도입니다.",
  ]) {
    const screened = pack.screenReply?.(r, dales);
    assert.ok(screened, r);
    assert.match(screened, /\[\[BOOK\]\]/);
    assert.doesNotMatch(screened, /\d/);
  }
});

test("availability claims are replaced", () => {
  for (const r of [
    "Yes, Saturday June 14 is available!",
    "We're fully booked on December 20.",
    "토요일은 예약 가능합니다.",
  ]) {
    assert.ok(pack.screenReply?.(r, dales), r);
  }
});

test("ordinary replies pass through", () => {
  for (const r of [
    "Every package includes full setup and takedown.",
    "You can check open dates in the booking form.",
    "The Grand Table Experience has 4 main courses and a carving station.",
    "Our MC has 16+ years of experience hosting events of 50 to 500+ guests.",
    "Dale's started catering in 2023.",
  ]) {
    assert.equal(pack.screenReply?.(r, dales), null, r);
  }
});

test("other verticals are unchanged", () => {
  assert.equal(getSafetyPack("clinic").detectEscalation("Is the lechon gluten free?"), false);
  assert.equal(getSafetyPack("law_firm").screenReply, undefined);
  assert.equal(getSafetyPack(undefined), getSafetyPack("clinic"));
});
