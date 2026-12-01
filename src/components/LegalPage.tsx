import type { ReactNode } from "react";
import Link from "next/link";
import { OPERATOR } from "@/lib/legal";

export default function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-2xl px-5 py-12 text-neutral-900">
      <nav className="mb-8 flex gap-4 text-sm text-neutral-500">
        <Link href="/about" className="hover:text-neutral-900">About</Link>
        <Link href="/privacy" className="hover:text-neutral-900">Privacy Policy</Link>
        <Link href="/terms" className="hover:text-neutral-900">Terms</Link>
      </nav>
      <h1 className="mb-1 text-2xl font-semibold">{title}</h1>
      <p className="mb-8 text-sm text-neutral-500">
        {OPERATOR.appName} · Last updated {OPERATOR.updated}
      </p>
      <div className="space-y-4 text-[15px] leading-relaxed [&_h2]:mt-8 [&_h2]:text-lg [&_h2]:font-semibold [&_a]:underline [&_ul]:ml-5 [&_ul]:list-disc [&_ul]:space-y-1">
        {children}
      </div>
    </main>
  );
}
