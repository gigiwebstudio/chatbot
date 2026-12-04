import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { OPERATOR } from "@/lib/legal";

export const metadata: Metadata = { title: `Privacy Policy - ${OPERATOR.appName}` };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy">
      <p>
        This policy explains how {OPERATOR.name} (&quot;we&quot;) handles information in {OPERATOR.appName}, the
        chat and booking assistant we operate on behalf of clinics (&quot;the clinic&quot;). The clinic decides what
        its assistant is used for and remains responsible for its own patients&apos; information.
      </p>

      <h2>1. Google user data</h2>
      <p>
        When a clinic owner connects their Google account, we request these permissions, and only these:
      </p>
      <ul>
        <li>
          <strong>Calendar events</strong> (calendar.events) - to create appointment events on the connected
          calendar when a visitor books.
        </li>
        <li>
          <strong>Free/busy</strong> (calendar.freebusy) - to see when the calendar is busy, so only open times are
          offered. We read busy time ranges, not event titles or details.
        </li>
        <li>
          <strong>Email address</strong> (userinfo.email) - to show the clinic which Google account is connected.
        </li>
      </ul>
      <p>We use this data only to provide the booking feature described above. We do not:</p>
      <ul>
        <li>sell Google user data or share it with third parties, except the service providers listed below that process it on our behalf to run the feature;</li>
        <li>use it for advertising, profiling or to train AI models;</li>
        <li>allow people at {OPERATOR.name} to read it, except with the clinic&apos;s consent, to investigate abuse or a security problem, or to comply with law.</li>
      </ul>
      <p>
        {OPERATOR.name}&apos;s use and transfer of information received from Google APIs to any other app will adhere to
        the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>
      <p>
        The only Google credential we keep is the clinic&apos;s long-term access token, which is encrypted before it is
        stored. It is deleted when the clinic disconnects or asks us to.
      </p>

      <h2>2. Visitor information</h2>
      <ul>
        <li>
          <strong>Booking form.</strong> A visitor&apos;s name, phone number, email and optional note are sent to the
          clinic&apos;s Google Calendar as part of the appointment event, and the visitor&apos;s name and email are
          used to send them a booking confirmation email. We do not store these details in our own database or
          logs. The clinic receives a new-booking alert that contains only the service and time.
        </li>
        <li>
          <strong>Chat messages.</strong> Messages are processed to produce an answer by our AI and search providers
          (Anthropic and Voyage AI). We do not save names, contact details or conversation transcripts in
          connection with an identity. We keep only anonymous usage counts (for example, that the chat was opened
          or a link was clicked) tied to a random session id.
        </li>
        <li>
          <strong>Bot protection.</strong> The booking form uses Cloudflare Turnstile, and we keep a short-lived,
          one-way hash of the visitor&apos;s network address for rate limiting. Neither is used to identify people.
        </li>
      </ul>
      <p>
        Visitors should not enter symptoms, medical history or other sensitive details in the chat or booking
        form; the assistant tells them so.
      </p>

      <h2>3. Service providers</h2>
      <p>
        Hosting and data storage (Vercel, Supabase), AI and search (Anthropic, Voyage AI), bot protection
        (Cloudflare), email delivery (Resend) and Google (Calendar). These providers may process data on servers outside Canada, including
        in the United States.
      </p>

      <h2>4. Your choices</h2>
      <ul>
        <li>
          A clinic can disconnect at any time at{" "}
          <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>, or ask us to
          disconnect and delete the stored token.
        </li>
        <li>
          A visitor can ask the clinic to correct or delete their appointment, or contact us about the data
          described here.
        </li>
      </ul>

      <h2>5. Contact</h2>
      <p>
        Questions or requests: <a href={`mailto:${OPERATOR.contactEmail}`}>{OPERATOR.contactEmail}</a>. We may update
        this policy; the date above shows the latest version.
      </p>
    </LegalPage>
  );
}
