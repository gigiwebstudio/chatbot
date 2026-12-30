# Dale's Food Products & Catering (tenant `dales`)

Catering client. Their site (`../dales-catering-website`) draws its own chat window and booking
form and calls `/api/chat` from its server (`src/lib/assistant.ts` there). This repo only answers.

## Status (2026-12-30)
- Deployed 2026-12-30 (`3cb11f7`, production `chatbot-tegk` = `https://booking.agoraproduction.ca`).
  Production check: Dale's allergy gate and `action: "book"`; YING MA booking (`bookTarget: online`) and
  emergency, Joayo and North Road answers unchanged.
- Ingested to production Supabase: 27 documents. Clinic id (Dale's `CHATBOT_CLIENT_ID`):
  `4355c37a-2632-4376-aafa-7b41f5f91b47`.
- Live test (`scripts/test-chat-report.catering.md`): all automated checks pass against a local dev server.
- Proxy key on (2026-12-30): its SHA-256 is in `dales.json` (`chatProxy.keySha256`, ingested); the
  key itself is only in Dale's `.env.local` and Vercel **preview** env (`CHATBOT_PROXY_KEY`,
  sensitive), next to `CHATBOT_URL` and `CHATBOT_CLIENT_ID`. Checked on production: the right key
  counts per visitor + tenant, a wrong key falls back to the per-IP limit.
- Left (Dale's repo): commit and deploy the `src/lib/assistant.ts` change that sends the headers
  (in that repo's working tree, not committed); set the same three env vars on Vercel
  **production** at launch; Turnstile on the site's `/api/assistant`.

| | |
|-|-|
| Seed | `supabase/seed/dales.json` (from the site's `src/content` and page copy, 2026-12-30) |
| Vertical | `catering`: prompt in `src/app/api/chat/route.ts`, safety in `src/lib/safety/catering.ts` |
| Booking | `config.booking.provider = "site_form"`: no calendar here, the chat returns `action: "book"` and the site opens its form |
| Tests | `npm run test:catering` (safety, offline). Live: `npm run test:chat -- --vertical=catering --clinic-id=4355c37a-2632-4376-aafa-7b41f5f91b47` |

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
- Every link whose text is a phone number is forced to `tel:` (all tenants: the model once linked
  the phone number to the email address).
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

Rotating the key: generate a new one into Dale's `.env.local` and Vercel env without printing
it, put only its SHA-256 in `dales.json` as `clinic.config.chatProxy.keySha256`, re-ingest, then
redeploy Dale's site. Until both sides match, Dale's falls back to the shared per-IP limit (no outage).

```sh
key=$(openssl rand -hex 32)
printf 'CHATBOT_PROXY_KEY=%s\n' "$key" >> ../dales-catering-website/.env.local   # and Vercel env
printf %s "$key" | shasum -a 256 | cut -d' ' -f1                                 # -> keySha256
unset key
```

Dale's `assistant.ts` change (written 2026-12-30, not committed in their repo yet):

```ts
headers: {
  "content-type": "application/json",
  "x-chatbot-key": process.env.CHATBOT_PROXY_KEY ?? "",
  "x-chatbot-visitor": visitorId, // HMAC of the visitor IP, computed in their route
},
```

## Updating the knowledge base
Edit `supabase/seed/dales.json` (facts from the site only; never prices: the order platform owns
them), then `npm run ingest -- supabase/seed/dales.json` (production: ask 슬기 first). Ingest
replaces all of Dale's documents and keeps the clinic id.

## Launch steps (ask 슬기 first: each touches production)
1. ~~Ingest~~ done 2026-12-30.
2. ~~Merge to `main` / deploy~~ done 2026-12-30 (`3cb11f7`). The phone-link fix applies to every tenant.
3. Dale's env: `CHATBOT_URL=https://booking.agoraproduction.ca`, `CHATBOT_CLIENT_ID` = the id above.
4. ~~Proxy key~~ on 2026-12-30; Dale's code that sends it still needs committing and deploying.
