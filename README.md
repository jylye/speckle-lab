# Speckle Lab

Sample catalogue and speckle calibration for the Noise X Plastic Panel prototyping (Modus Fōrma for TSA). Password protected, team access by invite code.

- **Catalogue**: sessions and tests laid out like the Session 2 report, with photos logged against each test (prototype, external face, internal face, overview) and moulding method.
- **Measure**: on any photo, set the scale from a ruler, pick a white or grey reference, draw an area and analyse. The app counts dark and light flecks, coverage, fleck size and colour.
- **Learning**: every measured photo updates the calibration for its moulding method (how much charged speckle shows on the face, fleck size, colour strength) and, with a neutral reference, the real base colour. The simulator uses it straight away. This is statistical calibration, not physics.
- **Simulator**: render any recipe for internal and external faces by method, save it as a planned test.

## Stack

One Cloudflare Worker (`src/index.js`) serving `public/` and a D1 database. Photos are stored in D1 in chunks (R2 not needed). Seed data (Session 2 tests, report photos and the T11 3D shape measurements) loads when the first account is created.

## One time setup

1. Cloudflare dashboard → Workers & Pages → Create → Import a repository → `jylye/speckle-lab`. Leave build command empty, deploy command `npx wrangler deploy`. The D1 database is created on first deploy.
2. Worker → Settings → Variables and secrets → add secret `INVITE_CODE` (any phrase). Redeploy.
3. Optional, for new test emails with Cloudflare Email Service: the sending domain must be onboarded in Cloudflare (Compute and AI, Email Service), and emailing teammates at any address needs the Workers Paid plan (the free plan only reaches verified addresses). Then add a plain variable `MAIL_FROM` such as `Speckle Lab <lab@yourdomain.com>`. The `EMAIL` binding is already in `wrangler.jsonc`.
   Other options, no Cloudflare domain needed:
   - Google Apps Script, no signup: paste `tools/mail-relay.gs` into a new Google Apps Script project, add a script property `KEY` (any long phrase), deploy it as a web app (execute as you, access anyone), then add Cloudflare secrets `MAIL_RELAY_URL` (the web app URL) and `MAIL_RELAY_KEY` (the same phrase). Emails come from your Google account (about 100 recipients a day on a free account).
   - Resend: create a free account at resend.com, add and verify your sending domain, make an API key, then add secrets `RESEND_API_KEY` (the key) and `MAIL_FROM` (for example `Speckle Lab <lab@yourdomain.com>`). Without a verified domain Resend only delivers to your own address. Each person can turn the emails off under Settings. `npm run test:notify` checks it against a fake mail server.
3. Open the site, choose create account, use that phrase. The first account is the admin. Invite others from Team.

Every push to `main` redeploys.

## Local

```
npm install
echo INVITE_CODE=testcode > .dev.vars
npx wrangler dev --port 8799
node test/worker.test.mjs   # on a fresh local database
```

Desktop alerts need no setup: in Settings each person turns on Desktop alerts on their own device. They use browser push (keys are generated and kept in the database on first use). On iPhone, add the site to the Home Screen first. `npm run test:notify` covers them.
