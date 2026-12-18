# Concrete Section Daily Schedule (GitHub Pages + Supabase)

Shared web app for the DelDOT Materials & Research **Concrete Section Daily Schedule**.
It reads the daily **DMF-16** Excel order forms, builds the day's schedule for every plant,
lets staff fill in Leave Time, Personnel (from the Concrete Roster), Vehicle and Comments,
prints the 3-ring binder page, and can email / text the next day's schedule automatically.

- **Website:** `web/` — a static site (Vite + plain JavaScript). GitHub Pages hosts it for free.
- **Backend:** `supabase/` — database tables with Row-Level Security, two Edge Functions
  (`inbound-email` for forwarded DMF-16 emails, `daily-dispatch` for the 5:00 PM send), and a timer (`pg_cron`).

Once set up, the concrete staff only open one bookmarked link, sign in, and use the schedule.
They never touch GitHub or Supabase.

> **Try it first without any accounts:** run the site in **Demo / Preview Mode** (see "Try it locally" at the bottom).

---

## What you need

1. A new email address for the concrete section (keeps it separate from other projects).
2. A new **GitHub** account using that email.
3. A new **Supabase** account using that email (sign up with the GitHub account is fine).
4. For automatic emailing: a free **Resend** account (resend.com) and a sending address.
5. Optional for texts to state phones: a **Twilio** account.
6. For forwarded emails: an inbound-email service that can POST to a web address
   (Postmark Inbound, Resend Inbound, SendGrid Inbound Parse, or Mailgun), **or** Power Automate.

---

## Step 1 — Create the Supabase project and tables

1. Sign in at https://supabase.com → **New project**. Name it e.g. `concrete-schedule`, choose a strong database password (save it somewhere safe), region East US.
2. Open **SQL Editor → New query**.
3. Open `supabase/migrations/001_initial_schema.sql` from this repo, copy all of it, paste it into the SQL Editor, and click **Run**.
   You should see "Success". This creates all tables, turns on security so only signed-in users can see data,
   and adds the 6 Heritage plants (Wilmington, Middletown, Dover, Seaford, Lincoln, Avondale) with blank phone numbers.
4. Copy your connection details from **Project Settings → API** (or the **Connect** button):
   - **Project URL** — looks like `https://abcdefgh.supabase.co`
   - **anon public key** (newer projects call it the **publishable key**) — safe to put in the website.

## Step 2 — Create the staff logins

1. In Supabase go to **Authentication → Users → Add user → Create new user**.
2. Enter the person's email and a password, and tick **Auto Confirm User**.
3. Repeat for each person who should use the schedule.
4. Recommended: **Authentication → Sign In / Providers → Email** → turn **off** "Allow new users to sign up",
   so strangers cannot create their own accounts.

## Step 3 — Deploy the Edge Functions and secrets

The easiest way without installing anything is the Supabase **Edge Functions** page in the dashboard
(**Edge Functions → Deploy a new function → Via Editor**), or the Supabase CLI on a computer.

**Dashboard method**
1. Create a function named `inbound-email`. Paste `supabase/functions/inbound-email/index.ts`,
   and add the shared files it imports under `_shared/` (`dmf16-parser.ts`, `schedule-apply.ts`). Deploy.
2. Create a function named `daily-dispatch`. Paste `supabase/functions/daily-dispatch/index.ts` and add
   `_shared/format-schedule.ts`. Deploy.
3. For **both** functions open the function's **Details** and turn **OFF** "Verify JWT" (also called "Enforce JWT verification").
   They do their own security checks (webhook secret / cron secret / signed-in user), and the email service and timer cannot send a Supabase login token.

**CLI method** (from the repo folder):
```bash
npx supabase login
npx supabase link --project-ref YOUR-PROJECT-REF
npx supabase functions deploy inbound-email --no-verify-jwt
npx supabase functions deploy daily-dispatch --no-verify-jwt
```

**Secrets** — Edge Functions → **Secrets** (or `npx supabase secrets set NAME=value`):

| Secret | Required? | What it is |
| --- | --- | --- |
| `INBOUND_WEBHOOK_SECRET` | Yes, for forwarded email | A long random password you make up. The email service must include it (see Step 5). |
| `CRON_SECRET` | Yes, for the 5 PM timer | Another long random password. Also saved in Vault in Step 6. |
| `RESEND_API_KEY` | Yes, to send email | API key from resend.com |
| `DISPATCH_FROM_EMAIL` | Yes, to send email | e.g. `Concrete Schedule <schedule@yourdomain.com>` (domain must be verified in Resend) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | Optional | Only if you want SMS texts to state phones |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to Edge Functions automatically.

## Step 4 — Put the website on GitHub Pages

1. On GitHub, create a new repository, e.g. `concrete-schedule` (Public is needed for free GitHub Pages on personal accounts; the site itself still requires sign-in to see any data).
2. Upload **everything in this folder** (including the hidden `.github` folder) to the repository, or push with git:
   ```bash
   git init
   git add .
   git commit -m "Concrete Section Daily Schedule"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/concrete-schedule.git
   git push -u origin main
   ```
3. In the repository go to **Settings → Pages**. Under **Build and deployment → Source**, choose **GitHub Actions**.
4. Optional but recommended: **Settings → Secrets and variables → Actions → New repository secret**, add
   - `VITE_SUPABASE_URL` = your Project URL
   - `VITE_SUPABASE_ANON_KEY` = your anon public key

   If you skip this, the website shows a one-time setup screen where you paste the same two values (saved in that browser).
5. Open the **Actions** tab. The "Deploy to GitHub Pages" workflow runs on every push to `main`.
   When it finishes, your link is `https://YOUR-USERNAME.github.io/concrete-schedule/`.
6. Open the link, sign in with a user from Step 2, and bookmark it. Share that bookmark with the concrete staff.

## Step 5 — Forward the daily DMF-16 emails to the app

Your Outlook rule already forwards outside Delaware's network (tested Dec 18, 2026). Now point it at the app.

The intake address is your `inbound-email` function:
`https://YOUR-PROJECT-REF.supabase.co/functions/v1/inbound-email?token=YOUR_INBOUND_WEBHOOK_SECRET`

Outlook cannot POST to a web address directly, so use one of these bridges:

- **Inbound email service (simplest):** In Postmark (Inbound), SendGrid (Inbound Parse), Mailgun (Routes) or Resend (Inbound),
  you get an email address like `abc123@inbound.postmarkapp.com`. Set that service's webhook URL to the intake address above.
  Then change your Outlook forwarding rule's destination to that inbound address.
  If the forwarding comes from your own mailbox, that mailbox address is the sender the app sees — add it to
  **Allowed Forwarder / Sender Emails** in Settings if you want to restrict senders.
- **Power Automate (stays in Microsoft 365 until the last step):** flow trigger "When a new email arrives" →
  "HTTP" action POST to the intake address, with header `x-webhook-secret` = your secret, and a JSON body:
  ```json
  { "from": "<sender>", "subject": "<subject>",
    "attachments": [ { "name": "<attachment name>", "contentBytes": "<attachment content bytes>" } ] }
  ```
  (Some Power Automate licenses require a premium connector for the HTTP action.)

Every forwarded import shows up under **Settings & Roster → Recent Imports & Dispatch Log**.
If a new tab arrives that isn't mapped yet, the app creates a plant and mapping automatically so nothing is lost; rename it in Settings.

## Step 6 — Turn on the 5:00 PM weekday auto-send

1. In Supabase: **Database → Extensions**, enable `pg_cron` and `pg_net`.
2. In **SQL Editor**, save the cron secret in Vault (use the same value as the `CRON_SECRET` secret):
   ```sql
   select vault.create_secret('paste-your-cron-secret-here', 'concrete_cron_secret');
   ```
3. Open `supabase/migrations/002_cron_dispatch.sql`, replace `YOUR-PROJECT-REF` with your project ref, paste into the SQL Editor, and **Run**.
4. In the app go to **Settings & Roster → Email & Notification Settings**:
   - tick **Enable automatic weekday send**, set the send time (default 05:00 PM) and time zone (Eastern),
   - choose **All active staff** or **Only assigned techs**, turn **Send email** / **Send SMS** on or off,
   - add tech emails and state phones in the Concrete Roster, and any supervisor addresses under Distribution / Extra Emails,
   - click **Save Email & Notification Settings**.
5. Click **Send Test / Dispatch Now** with your own email in "Test email to" to check it. The real result is shown.

The timer checks every 15 minutes on weekdays. The function looks at the current **America/New_York** time, so daylight saving
is handled automatically, it sends only once per day, and changing the send time in Settings never requires changing SQL.
The auto-send covers the **next weekday's** schedule (Friday evening sends Monday's).

## Everyday use

- **Daily Schedule:** pick the date, drag & drop DMF-16 files (or let forwarded emails import them), fill in Leave Time,
  Personnel, Vehicle, Comments, then **Print Sheet**, **Export CSV**, or **Notify / Email Staff**.
- Re-importing the same plant tab for the same date replaces only that tab's imported orders and notes; your manual entries stay.
- Changes are shared live with everyone signed in. Use **Refresh** in the header if needed.
- **Import Backup (JSON)** accepts backups exported from the earlier standalone HTML app (`schemaVersion: 1`).

## Try it locally (Demo / Preview Mode)

```bash
cd web
npm install
npm run build
npm run preview
```
Open the address shown, click **Try Demo / Preview Mode**, then **Load Sample** to load the sample Heritage DMF-16.
Demo data stays in that browser only and nothing is emailed.

## Repository layout

```
web/                     Website source (Vite). `npm run build` writes web/dist for GitHub Pages.
  index.html
  src/main.js            Startup: setup screen, sign-in, Demo mode, live refresh
  src/ui.js              Screens and buttons
  src/lib/parser.js      DMF-16 Excel parser (same logic as the standalone app)
  src/lib/model.js       Schedule data model, import merge rules, CSV/backup
  src/lib/notify.js      Email / text message formatting
  src/lib/backend.js     Demo storage (browser) and Supabase storage
  public/sample/         Sample DMF-16 workbook for Load Sample
supabase/migrations/     001 tables + security, 002 5 PM timer
supabase/functions/      inbound-email, daily-dispatch, _shared helpers
.github/workflows/       Auto-deploy to GitHub Pages
tests/                   Parser checks and local database / function tests
```
