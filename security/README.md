# ULETrack security upgrade — runbook

Moves ULETrack from "anyone with the public key can read or change everything"
to database-enforced, per-role access. Done in three stages. Each one is safe
to stop after.

| File | When | What it does |
|---|---|---|
| `stage1-secure-login.sql` | Step 1 | Adds secure, server-side sign-in. Changes nothing existing. |
| *(site update — already on GitHub)* | Automatic | Site uses secure sign-in once Step 1 is installed. Falls back to the old login if it isn't. |
| `stage3-lockdown.sql` | Step 3, at a quiet time | Replaces the "Allow all" rules with per-role rules. |
| `stage3-UNDO.sql` | Emergency only | Puts "Allow all" back. Data untouched; sign-ins keep working. |
| `stage1-UNDO.sql` | Emergency only | Removes the secure sign-in (run stage3-UNDO first and restore the old site). |
| `stage4-customer-features.sql` | Any time after Step 3 | Adds rep contact info + customer release requests. Additive only. |
| `stage5-notifications.sql` | After the notify function is deployed | Email notifications (release updates, request alerts, Friday summary). |
| `stage5-UNDO.sql` | Emergency only | Turns email notifications off and removes them. |
| `stage6-vpes-side.sql` | After the updated notify function is deployed | Adds the VPES side (uletrack.com/vpes) and the wall between it and ULE. |
| `stage7-vpes-email.sql` | After Stage 6 | Adds a separate VPES email address for logins that use both sides. |
| `stage6-UNDO.sql` | Emergency only | Removes the wall. Refuses to run while VPES jobs or logins exist. |
| `stage4-UNDO.sql` | Emergency only | Removes rep info + release requests (deletes saved requests). |

## Step 1 — install secure sign-in
1. Supabase → ULETrack project → **SQL Editor** → **+ New query**.
2. Paste all of `stage1-secure-login.sql` → **Run**.
3. Expect one row: `Stage 1 installed | 7 | 0`.

## Step 2 — confirm it works (2 minutes)
1. Open uletrack.com and hard refresh (**Ctrl+Shift+R**).
2. You'll see *"ULETrack has a security upgrade. Please sign in again"*. Sign in with your usual password.
3. Click **Admin**. The banner at the top must be green: **"Secure sign-in active."**
   - Red ("token is not reaching the database") → **stop. Do not run Step 3.**
4. Optional: in the SQL Editor run
   `select count(*) from app_credentials where pw_hash is not null;` — the count goes up as people sign in.

## Step 3 — lock it down (evening or weekend)
1. SQL Editor → paste all of `stage3-lockdown.sql` → **Run**.
2. Expect a list of 25 rules, all starting with `ule_`.
3. Check (a phone on cellular works as a second browser):
   - You (admin) still see every job and can log a release.
   - A customer login sees only their assigned job(s).
   - Signed out, the site shows nothing but the sign-in screen.

## Step 4 — customer features (rep info + release requests)
1. SQL Editor → paste all of `stage4-customer-features.sql` → **Run**.
2. Expect one row: `Stage 4 installed | 3 | 4`.
3. Hard refresh uletrack.com. Admin → each customer login now has **ULE rep → Set rep**.
   ("Fill from team member" copies a name/email; tick "Also apply to the other … logins" to set a whole company at once.)
4. Customers see their rep on their job screen and on reports, plus a **Request a release** button.
   Staff see a **Requests** button (gold count = open requests). **Release…** opens the bulk-release form pre-filled;
   submitting it marks the request released. **Decline** lets you send the customer a short note.
- Customers enter **who is requesting** (name required; phone/email optional, remembered on their device) and an optional release name/#.
  Both carry onto the release and show in the release log, PDF reports and Excel. Staff can also fill "Requested by" on any bulk release.
- Re-run this file any time it's updated — it's safe to run more than once.
- Until Stage 4 is run, these features stay hidden and everything else works as before.
- Database rules: customers can only request on jobs assigned to them, can only cancel (not edit) their own open
  requests, and can't fake who sent a request. Only admins can change rep info.

## Step 5 — email notifications
**A. Resend (sends the emails, free up to 3,000/month)**
1. Sign up at resend.com.
2. **Domains → Add domain → `uletrack.com`.** Resend shows 3–4 DNS records. Add them wherever uletrack.com's DNS is managed
   (the company you bought the domain from). Wait until Resend says **Verified** (usually minutes).
3. **API Keys → Create API key** (sending access). Copy it — it starts with `re_`.

**B. Supabase Edge Function**
1. Supabase → ULETrack project → **Edge Functions → Deploy a new function → Via editor**.
2. Name it exactly **`notify`**. Replace the sample code with all of `supabase/functions/notify/index.ts`. **Deploy**.
3. Open the function's settings and turn **off** "Enforce JWT verification" (the function checks its own secret instead). Save.
4. **Edge Functions → Secrets → Add**: name `RESEND_API_KEY`, value = the key from A3.

**C. Database**
1. SQL Editor → paste all of `stage5-notifications.sql` → **Run**.
2. Expect: `Stage 5 installed | 2 | 2`.

**D. Check it**
1. uletrack.com → **Admin → Send test** (top of the panel). The email should arrive within a minute.
2. Every customer login needs an email to get anything: Admin → **✉ Email** on each customer. The panel flags logins with no email.
3. Reps get request alerts automatically (from the rep email on the customer's login). Anyone else on the team can tick
   **New request alerts** in Admin, or in their own 🔔 Email settings.

**What goes out**
- Release logged → customer contacts on the job (a bulk release = one email). Marked Delivered → one more email.
- Customer request → the customer's rep + staff who opted in (admins if nobody is set up).
- Fridays ~2pm ET → one summary per customer contact covering all their jobs with activity that week.
- Customers choose All / Friday only / Off from the 🔔 button; every email links to those settings.
- Pause everything: `update public.notify_config set value='true' where key='paused';` (set back to `false` to resume).
- Customer emails never include supplier, need-by, notes or who logged a release.

## Step 6 — the VPES side (uletrack.com/vpes)
Order matters: emails first, then the database, then the page.
1. Supabase → **Edge Functions → notify** → replace the code with all of `supabase/functions/notify/index.ts` → **Deploy**.
   (Skipping this would send VPES request alerts to the ULE team.)
2. SQL Editor → paste all of `stage6-vpes-side.sql` → change `YOUR-USERNAME` to your own username → **Run**.
3. Expect one row: `Stage 6 installed | 10 | (your ULE jobs) | 0 | (your username)`.
4. Merge the `vpes/` folder to GitHub, then sign in at uletrack.com/vpes with your usual login.
5. **Admin → Create a login** for each VPES team member and contractor. ULE logins don't work there, and VPES logins don't work on uletrack.com.

- The VPES page is this same site with `vpes/brand.js` applied, so ULETrack updates reach it automatically.
  After changing sign-in, Admin or invite code in `index.html`, open uletrack.com/vpes once to make sure it still loads.
- If you ever re-run Stage 1 or 3, run Stage 6 again right after.
- Logins marked `both` see a **ULE | VPES** switch at the top of the page. Nobody else does.
- Let someone else use both sides: `update public.users set side='both' where username='NAME';`

## If something goes wrong
**Once the VPES side is in use, do not run `stage3-UNDO.sql`:** it opens every job on both sides to anyone.
To take only VPES offline, use the two lines at the top of `stage6-UNDO.sql`.

Before VPES: run `stage3-UNDO.sql`. Everything returns to how it worked before Step 3,
including for people already signed in. Nothing is deleted.

## What changes for people
- Everyone signs in once more after the update; usernames and passwords stay the same.
- **Forgot password** now says to contact a ULE rep. Admins reset passwords from
  the Admin panel (**Reset PW**). Emailed resets were never configured, so nothing
  that worked before is lost.
- New self-signups are view-only customers and see **no jobs** until an admin assigns one.
- Live updates arrive within ~15 seconds instead of instantly (the instant-update
  channel can't carry the sign-in token; the 15-second refresh already handles this).
- PMs and coordinators can technically read all jobs at the database level (they're
  ULE staff). The app still shows them only their assigned jobs.

## How it works (for whoever maintains this)
- Sign-in calls `app_login`, which checks the password inside the database and returns
  a random 30-day session token. Passwords are bcrypt-hashed in `app_credentials`;
  old-style hashes upgrade on first sign-in.
- The site sends the token on every request as the `x-ule-session` header (with an
  `x-client-info` fallback). Rules call `app_uid()` / `app_role()` to see who is asking.
- `app_credentials` and `app_sessions` have row security with no rules, so the API
  can never read them. `app_new_session` cannot be called from a browser.
- Tested 2026-10-08 against a local copy of this schema (Postgres 16 + PostgREST 12):
  50 database checks + 24 end-to-end browser checks, plus both undo scripts.
