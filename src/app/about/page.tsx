import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { OPERATOR } from "@/lib/legal";

export const metadata: Metadata = { title: `About - ${OPERATOR.appName}` };

export default function AboutPage() {
  return (
    <LegalPage title={OPERATOR.appName}>
      <p>
        {OPERATOR.appName} is a front-desk chat assistant that {OPERATOR.name} builds for small health and
        professional-services clinics. It sits on a clinic&apos;s own website, answers common questions using
        only information the clinic has approved, and lets visitors book an appointment without leaving the chat.
      </p>
      <h2>What it does with Google Calendar</h2>
      <p>
        When a clinic chooses to connect its Google Calendar, the assistant can (1) read the calendar&apos;s
        free/busy times to show visitors which appointment times are open, and (2) create an appointment event on
        that calendar, with the visitor as a guest, when they book. Access is granted by the clinic itself through
        Google&apos;s consent screen, and the clinic can remove it at any time at{" "}
        <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.
      </p>
      <h2>What it is not</h2>
      <p>
        The assistant does not give medical, legal or other professional advice, and it is not for emergencies. In
        an emergency, call 911.
      </p>
      <h2>Learn more</h2>
      <ul>
        <li>
          <a href="/privacy">Privacy Policy</a> - what data is used and how
        </li>
        <li>
          <a href="/terms">Terms of Service</a>
        </li>
        <li>
          Contact: <a href={`mailto:${OPERATOR.contactEmail}`}>{OPERATOR.contactEmail}</a>
        </li>
      </ul>
    </LegalPage>
  );
}
