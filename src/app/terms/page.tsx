import type { Metadata } from "next";
import LegalPage from "@/components/LegalPage";
import { OPERATOR } from "@/lib/legal";

export const metadata: Metadata = { title: `Terms of Service - ${OPERATOR.appName}` };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of Service">
      <p>
        These terms apply to your use of {OPERATOR.appName}, operated by {OPERATOR.name}, on a clinic&apos;s website
        or by a clinic that connects it to its Google Calendar.
      </p>
      <h2>Information only</h2>
      <p>
        The assistant answers using information supplied by the clinic. It does not provide medical, legal or other
        professional advice, diagnosis or treatment recommendations, and it cannot guarantee any outcome. It is not
        for emergencies - call 911 or go to the nearest emergency department.
      </p>
      <h2>Bookings</h2>
      <p>
        A booking is an appointment request placed on the clinic&apos;s calendar. The clinic is responsible for the
        appointment, its availability and its own cancellation terms. Contact the clinic to change or cancel.
      </p>
      <h2>Acceptable use</h2>
      <p>
        Do not misuse the assistant, attempt to disrupt it, submit false or abusive bookings, or enter other
        people&apos;s information without permission. We may block access that appears abusive.
      </p>
      <h2>Clinics</h2>
      <p>
        A clinic that connects its Google Calendar confirms it is authorised to do so, remains responsible for its
        patients&apos; information, and may disconnect at any time (see the Privacy Policy).
      </p>
      <h2>Availability and liability</h2>
      <p>
        The service is provided &quot;as is&quot; and may be unavailable from time to time. To the extent permitted
        by law, {OPERATOR.name} is not liable for missed or incorrect appointments arising from its use.
      </p>
      <h2>Contact</h2>
      <p>
        <a href={`mailto:${OPERATOR.contactEmail}`}>{OPERATOR.contactEmail}</a>
      </p>
    </LegalPage>
  );
}
