# Dale's Food Products & Catering (tenant `dales`)

Catering client. Their site (`../dales-catering-website`) draws its own chat window and booking
form and calls `/api/chat` from its server (`src/lib/assistant.ts` there). This repo only answers.

| | |
|-|-|
| Seed | `supabase/seed/dales.json` (from the site's `src/content` and page copy, 2026-12-30) |
| Vertical | `catering`: prompt in `src/app/api/chat/route.ts`, safety in `src/lib/safety/catering.ts` |
| Booking | `config.booking.provider = "site_form"`: no calendar here, the chat returns `action: "book"` and the site opens its form |
| Tests | `npm run test:catering` (safety, offline). After ingest: `npm run test:chat -- --vertical=catering --clinic-id=<id>` |

## Rules
- Allergy, intolerance, cross-contamination and "we got sick" messages never reach the model: they
  get a fixed "please check with our team" reply with phone and email (`escalate: true`).
  An allergic reaction happening now gets the 911 message.
- No prices, dates or availability in the knowledge base. A reply that states a price, or says a
  date is open/booked, is replaced with "see the booking form" + `action: "book"`.
- Questions about booking, dates, prices or quotes return `action: "book"` (except cancel/change).
- Not in the seed on purpose: every value in the site's `docs/placeholder-values.md` (prices,
  30-guest minimum, 7-day lead time, 2 events/day, full/deposit payment, GST), reviews, and the
  second email address (`docs/owner-questions.md` #11). New services are names only.
- Links are site paths (`/catering#grand-table`), so the same KB works on staging and the real domain.

## Rate limit (must be set before launch)
Every Dale's visitor reaches us from Dale's server IP, so the default limit (60 messages / 10 min
per IP) would be shared by all of their visitors. `src/lib/chatLimit.ts` supports server-proxied
tenants:

1. Dale's site limits each visitor itself (real IP, e.g. 30 / 10 min) and adds Turnstile to the
   chat endpoint - it's the only side that sees the visitor.
2. Dale's server sends two headers to `/api/chat`:
   - `x-chatbot-key`: a shared secret (Dale's server env `CHATBOT_PROXY_KEY`, never the browser)
   - `x-chatbot-visitor`: an opaque per-visitor id, e.g. HMAC-SHA256 of the visitor IP with a
     site-side secret, hex. Never a raw IP, name or email.
3. With a valid key we limit per visitor id (30 / 10 min) plus a tenant-wide cap (600 / 10 min,
   so rotating ids can't run up the bill). Missing or wrong key = the old per-IP limit, so no
   other tenant changes.

Turning it on: generate the secret into Dale's env without printing it, put only its SHA-256 in
`dales.json` as `clinic.config.chatProxy.keySha256`, re-ingest.

```sh
key=$(openssl rand -hex 32)
printf 'CHATBOT_PROXY_KEY=%s\n' "$key" >> ../dales-catering-website/.env.local   # and Vercel env
printf %s "$key" | shasum -a 256 | cut -d' ' -f1                                 # -> keySha256
unset key
```

Dale's `assistant.ts` change (their repo, not done here):

```ts
headers: {
  "content-type": "application/json",
  "x-chatbot-key": process.env.CHATBOT_PROXY_KEY ?? "",
  "x-chatbot-visitor": visitorId, // HMAC of the visitor IP, computed in their route
},
```

## Launch steps (ask 슬기 first: each writes to production)
1. Ingest: `npm run ingest -- supabase/seed/dales.json` -> prints the clinic id = Dale's `CHATBOT_CLIENT_ID`.
2. `npm run test:chat -- --vertical=catering --clinic-id=<id>` against a local dev server.
3. Merge to `main` / deploy (the code is inert for other tenants: `catering` and `site_form` are new values).
4. Proxy key (above) before Dale's site is public.
