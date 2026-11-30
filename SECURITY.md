# Security

## What the portal stores, and where

Everything lives in Google Sheets and Drive owned by whoever deployed the Apps Script:

- **The course sheet** holds the doubt queue (text, student name, roll number, email), the staff
  list, the roll list, published seating, mark queries, notice and activity logs.
- **The class register and the grade sheet** are only read, never written.
- **Drive** holds the photos and PDFs attached to doubts and answers, shared with staff only.

Cloudflare stores no data. It keeps three secrets (the Apps Script URL, the API secret and the
session key) and serves the pages.

## How access is enforced

- **Sign-in.** The Worker checks Google's signature on every sign-in (issuer, audience, expiry and
  verified email) and accepts only accounts on `ALLOWED_DOMAIN`. A student must also be on the roll
  list.
- **Sessions.** A session is an HMAC-signed cookie (HttpOnly, Secure, SameSite=Lax) that lasts 12
  hours. POST requests whose Origin is not the site itself are refused.
- **The Apps Script web app** is reachable by anyone, but it rejects every request that does not
  carry `API_SECRET`. It acts on the email the Worker has verified.
- **Students** only ever receive their own register row, marks, seat, doubts and files.
  Unreleased marks never leave the script.
- **Staff and admin rights** are checked by the Worker and checked again by the script on every
  request, against the Staff tab and the admin list.
- **Admin "view as student"** is read-only, and each visit is written to the activity log.

## Keeping it safe

- Never commit `.dev.vars`, API secrets or real class lists. The roll list belongs in the course sheet.
- **Rotating the API secret:** run `generateApiSecret` in the Apps Script editor, then run
  `npm run setup` (or `npx wrangler secret put API_SECRET`).
- **Signing everyone out:** run `npx wrangler secret put SESSION_SECRET` with a new random value.
- Remove former TAs from the Staff tab, and former admins on Admin › Settings.

## Reporting a problem

Please open a private security advisory on GitHub (Security › Report a vulnerability) rather than a
public issue.
