# Environment & deployment recovery checklist

What to re-create, in order, if the Reservia ERP/CRM **environment** (Vercel projects, DNS, storage
accounts, API integrations) were lost or had to be rebuilt from scratch - as opposed to losing the
**data**, which is Admin -> Backup & Restore itself (`backend/server/backup/backup.service.js`'s
own header comment documents that system in full), or losing the **source
code**, which is [`recovery-source-code.md`](recovery-source-code.md).

Names only below - **no real values, no example secrets**. Every real value lives in exactly one
of: the Vercel project's own Environment Variables (production), a developer's local
`backend/config.env` / `frontend/.env.local` (gitignored, never committed), or a password manager
for the external accounts themselves (MongoDB Atlas, Cloudinary, GitHub, DNS registrar, SMTP
provider, the off-site storage provider). This checklist assumes none of those are available and
everything is being rebuilt from the account owner's memory/records plus this repository.

## 0. What you need before starting

- Access to (or the ability to recover) the accounts this system depends on: Vercel (the account
  that owns both the backend and frontend projects, and `Reservia_Website`'s), MongoDB Atlas,
  Cloudinary, the domain registrar/DNS host for `reservia-energy.com`, the SMTP provider, GitHub
  (`hashem03x/reservia_accounting_system` and the sibling website repo).
- The latest known-good full backup (`.rsvbak` file, Admin -> Backup & Restore) - or a live
  MongoDB Atlas cluster that already has the data.
- This repository checked out at the commit you intend to deploy (`recovery-source-code.md` covers
  recovering the repository itself if that is also lost).

## 1. Database (MongoDB Atlas)

1. Confirm/re-create the Atlas cluster and database user. The connection string **must** point at
   a replica set (Atlas always is one) - several features (orders, payments, advances, journal
   reversals, year-end close) use multi-document transactions and fail outright against a
   standalone `mongod`.
2. Restore the data: either point `DB_URI` at a cluster that already has it, or deploy the backend
   with an empty cluster and use Admin -> Backup & Restore to restore the latest `.rsvbak` (needs
   at least one admin user to exist first - `npm run db:create-admin` locally against that
   cluster, or `db:bootstrap-super-admin`/`db:bootstrap-platform-admin` - see
   `docs/database-initialization.md`).
3. Note the database name encoded in `DB_URI` - if it is omitted, the driver silently uses `test`.

## 2. Backend Vercel project (reservia backend)

Recreate the project (`vercel link` / import the GitHub repo), Root Directory = `backend/`, then
set these in **Settings -> Environment Variables, Production** (names from
`backend/.env.example` and `docs/environment-variables.md` - consult those files for what each
one is for and whether it is a secret):

| Group | Variables |
| --- | --- |
| Core (required) | `NODE_ENV=production`, `DB_URI`, `JWT_SECRET_KEY`, `REFRESH_TOKEN_SECRET_KEY`, `JWT_EXPIRES_IN`, `REFRESH_TOKEN_EXPIRES_IN` |
| URLs / CORS | `BASE_URL`, `DEV_URL`/`PROD_URL`, `FRONTEND_URL`, `WEBSITE_PRODUCTION_ORIGINS` |
| Images / documents | `CLOUDINARY_URL`, `IMAGE_QUALITY` |
| Outbound email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_NAME` |
| Backup & Restore | `BACKUP_STORAGE` (leave unset - defaults to `gridfs` on Vercel), `BACKUP_MAX_UPLOAD_MB`, `CRON_SECRET` (**required** for the backup cron and the website scheduled-publish cron - see section 4) |
| Off-site backup copy (optional - new) | `BACKUP_OFFSITE_BUCKET`, `BACKUP_OFFSITE_ACCESS_KEY_ID`, `BACKUP_OFFSITE_SECRET_ACCESS_KEY`, `BACKUP_OFFSITE_ENDPOINT`, `BACKUP_OFFSITE_REGION`, `BACKUP_OFFSITE_FORCE_PATH_STYLE`, `BACKUP_OFFSITE_PREFIX` |
| Website CMS publishing | `WEBSITE_PUBLISH_DEPLOY_HOOK_URL`, `WEBSITE_PREVIEW_DEPLOY_HOOK_URL`, `WEBSITE_PUBLIC_URL`, `WEBSITE_PREVIEW_URL`, `WEBSITE_EDITOR_URL`, `WEBSITE_PREVIEW_ORIGINS`, `WEBSITE_PREVIEW_SECRET`, `WEBSITE_ALLOWED_ORIGINS`, `WEBSITE_MEDIA_DRIVER` (leave unset in production), `WEBSITE_SECRET_KEY` |
| Website source control | `WEBSITE_GITHUB_TOKEN`, `WEBSITE_GITHUB_REPO`, `WEBSITE_GITHUB_BASE_BRANCH`, `WEBSITE_GITHUB_WORK_BRANCH` |
| CRM integrations | `INTEGRATION_SECRETS_KEY` (required to save credentials from the CRM Integrations page - losing/rotating it makes saved secrets unreadable), `META_VERIFY_TOKEN`, `META_APP_SECRET`, `META_PAGE_ACCESS_TOKEN`, `META_PAGE_ID`, `META_GRAPH_API_VERSION`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `TIKTOK_ACCESS_TOKEN`, `TIKTOK_APP_ID`, `TIKTOK_APP_SECRET`, `TIKTOK_ADVERTISER_ID`, `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_CLIENT_ID`, `GOOGLE_ADS_CLIENT_SECRET`, `GOOGLE_ADS_REFRESH_TOKEN`, `GOOGLE_ADS_LOGIN_CUSTOMER_ID`, `GOOGLE_ADS_CUSTOMER_ID` |
| HR Portal | `HR_PAY_ENCRYPTION_KEY` (**required** in production - refuses to store pay without it; losing it makes stored pay unreadable), `HR_ERP_API_TOKEN`, `HR_MAIL_FROM` |
| Public lead intake | `WEBSITE_PRODUCTION_ORIGINS`, `PUBLIC_LEAD_RATE_LIMIT_MAX`, `PUBLIC_LEAD_RATE_LIMIT_WINDOW_MIN`, `CRM_INTEGRATION_RATE_LIMIT_MAX`, `CRM_INTEGRATION_RATE_LIMIT_WINDOW_MIN`, `CRM_GOOGLE_ADS_ACCEPT_TEST_LEADS` |
| Misc | `DB_URL` (secondary health-check only - leave empty unless that endpoint is actually used), `DEFAULT_LANGUAGE`, `DEFAULT_LOCALE`, numbering-range variables (`CUSTOMER_NUMBER_RANGE_*`, `JOURNAL_ENTRY_NUMBER_RANGE_*`, `ACCOUNT_CODE_*`) only if they must differ from the built-in defaults |

Vercel project settings (not environment variables):

- **Build**: no override needed - `vercel.json` already defines the build (`api/index.js`, see
  below) and now also a `crons` entry. Root Directory must be `backend/` so `vercel.json` is found.
- **Cron Jobs** (Settings -> Cron Jobs, or the `crons` key in `backend/vercel.json`, already
  present after this change): confirm **Cron Jobs are enabled for the project/plan** - available
  on every Vercel plan, but the Hobby plan only runs crons once a day and at an imprecise time
  ("within the scheduled UTC hour", not on the minute); Pro/Enterprise run them with minute
  precision. The schedule is fixed in `vercel.json` (`"0 0 * * *"`, UTC) and only changes on
  redeploy - it does **not** automatically follow the in-app Admin -> Backup & Restore schedule
  setting (`backupTime`/`timezone`), which only drives the local `node-cron` scheduler when NOT
  running on Vercel. If the in-app time is ever changed, update `backend/vercel.json`'s cron
  schedule to match and redeploy. Vercel Cron also only fires against **Production** deployments
  and does not retry automatically on failure - the integrity spot-check and off-site-copy alerting
  (`backup.notifier.js`) are what surface a failed run; there is no platform-level retry to rely on.
- **Domains**: the production domain(s) this API answers on (see section 5), and confirm `VERCEL`
  is set automatically (never set it by hand) - it is what makes the backup scheduler and
  settings.json writes skip themselves safely in serverless.
- **Node.js version**: match `backend/package.json`'s `engines.node` (`24.x`) as closely as the
  Vercel runtime options allow.

## 3. Frontend Vercel project (ERP/CRM portal)

Root Directory = `frontend/`. Environment variables (all **public** - embedded in the browser
bundle, never secrets - see `frontend/.env.example`):

| Variable | Notes |
| --- | --- |
| `VITE_API_URL` | The backend's production URL **with** `/api/v1`, no trailing slash |
| `VITE_ABOUT_ID` | The `_id` of the single About document - read it from the restored database's `aboutusandsubcategories` collection after the database is back |
| `VITE_*_PER_PAGE` (optional) | Table page sizes - defaults are fine if unset |

Set the backend's `FRONTEND_URL` to this project's exact production origin (no trailing slash) -
without it the backend falls back to the known `reserviafrontend.vercel.app` default, which is
only correct if the domain is unchanged.

## 4. Reservia_Website Vercel project (public marketing site + CMS build)

This is a **separate sibling repository and Vercel project** (`Reservia_Website` /
`reservia_website` on GitHub) - see `docs/deployment-vercel.md`'s "Website CMS publishing"
section for the full publish pipeline. To recover it:

1. Re-link/import the `reservia_website` repository as its own Vercel project.
2. **Production environment variables**: `CMS_API_URL` and `VITE_CMS_API_URL` (both = the backend's
   production URL + `/api/v1`), `VITE_SITE_URL` (the site's own public URL).
3. **Settings -> Git -> Production Branch** = `main`.
4. **Settings -> Git -> Deploy Hooks**: create a hook for branch `main`; put its URL into the
   **backend** project's `WEBSITE_PUBLISH_DEPLOY_HOOK_URL`.
5. On the backend project, also set `WEBSITE_PUBLIC_URL` to this site's address.
6. This repository's own scheduled-publish cron (`GET /api/v1/website/pages/cron/scheduled`) reuses
   the backend's `CRON_SECRET` - no separate secret or Vercel Cron entry needed on this project.

**Note on this project's own backups**: `Reservia_Website` has **no backup/restore mechanism of
its own** - it is a thin static build driven entirely by content stored in the SAME backend
database that Admin -> Backup & Restore already covers (pages/blog posts are collections in that
one MongoDB database). Recovering the backend's database and re-running (or waiting for) a CMS
publish is therefore sufficient to recover the website's content; there is no separate website
database or file store to restore. This is a real, currently-unaddressed gap if the requirement
is ever "the website's own deploy configuration/build artifacts need point-in-time recovery
independent of the backend" - out of scope for this change; flagged here for visibility.

## 5. DNS / domain mappings

Record, for whichever domains are actually in production use:

| Host | Points at | Where to set it |
| --- | --- | --- |
| `reservia-energy.com` / `www.reservia-energy.com` | `Reservia_Website` Vercel project | Vercel project Domains + the registrar's DNS (A/CNAME per Vercel's instructions) |
| The backend's production domain (custom domain, or the default `*.vercel.app`) | Backend Vercel project | Vercel project Domains |
| The ERP/CRM frontend's production domain | Frontend Vercel project | Vercel project Domains |

After any domain change, update the dependent variables on the OTHER projects: backend's
`FRONTEND_URL`/`WEBSITE_PRODUCTION_ORIGINS`/`WEBSITE_PUBLIC_URL`, frontend's `VITE_API_URL`,
website's `CMS_API_URL`/`VITE_CMS_API_URL`/`VITE_SITE_URL`.

## 6. Storage configuration

| Store | What it holds | Recovery notes |
| --- | --- | --- |
| MongoDB Atlas | Every business collection, including GridFS buckets `attachmentfiles` (PDF attachments) and `backupfiles` (if `BACKUP_STORAGE=gridfs`) | Section 1 above |
| Cloudinary | Customer/vendor documents, project contracts, brand/category/product images uploaded through Cloudinary-backed flows | Re-create the account/API credentials (`CLOUDINARY_URL`); a full backup carries the actual document bytes (not just URLs), so a restore can re-upload anything missing from a fresh Cloudinary account |
| Backend server disk (`backend/uploads`) | Product/category/brand/warehouse/user/logo images saved directly on disk | Ephemeral on Vercel (serverless, no persistent disk) - a full backup carries these bytes too, restored to whatever disk the backend currently runs on. On a traditional host/Docker, mount `uploads/` as a persistent volume |
| Off-site backup copy (new, optional) | A second copy of each completed backup file, in any S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2) | Env vars in the table above (`BACKUP_OFFSITE_*`, documented in `backend/.env.example`); this is additive insurance on top of the primary GridFS/filesystem store, not a replacement for it |

**Off-site key: least privilege (Opus review, 22 Dec 2026, finding 6).** `backup.offsite.js` only ever calls `PutObject`/`HeadObject` - its own `remove()` export exists but nothing in this codebase calls it yet (a separate, deliberately-unfixed finding - see the implementation report's Outstanding Issues). Issue the access key with **PutObject + GetObject/HeadObject only, no DeleteObject** - a key that can write but never delete is worth little to an attacker who compromises the backend process, since they still can't erase the off-site copies to cover their tracks. Also turn on the bucket's own versioning (and object lock / WORM if the provider offers it) so even a key that later does gain delete rights can't make a copy unrecoverable. Document which access key is in use and its exact permission set outside this repository, the same as every other credential on this page.

## 7. API integrations

For each integration actually in use (CRM Integrations page), confirm the credential still works
after recovery and re-enter it there if `INTEGRATION_SECRETS_KEY` had to be rotated (rotating it
invalidates everything previously saved through that page):

- Meta (WhatsApp Business Platform, Meta Lead Ads / Facebook & Instagram instant forms)
- TikTok Marketing API
- Google Ads API
- SMTP provider (password-reset emails, backup-failure alerts, HR payslip emails)
- GitHub (Website > Code workspace's fine-grained token for the `Reservia_Website` repository)

## 8. Auth configuration

- `JWT_SECRET_KEY` / `REFRESH_TOKEN_SECRET_KEY`: if these are ever rotated, every signed-in session
  is invalidated at once (by design - this is the "kill all sessions" lever, not a bug).
- Cookie flags are driven by `NODE_ENV` (`server/utils/cookieOptions.js`) - production always needs
  `NODE_ENV=production` for `SameSite=None; Secure` cross-site cookies to work with the separate
  frontend domain.
- `HR_PAY_ENCRYPTION_KEY` / `INTEGRATION_SECRETS_KEY` are not auth per se but are "lose the key, lose
  the data" encryption keys in the same category - back them up like credentials, not like config.

## 9. Verify after rebuilding

1. `GET /` and `GET /api/v1/health` on the backend answer `200` with no database dependency.
2. Sign in on the frontend; confirm cookies are set and a second request is authenticated.
3. Admin -> Backup & Restore: health panel shows a next scheduled run, and (if configured) an
   off-site copy status; take one manual backup and confirm it verifies.
4. Admin -> Backup & Restore -> Vercel Cron: trigger `GET /api/v1/admin/backup/cron` once by hand
   (with the real `CRON_SECRET` as a Bearer token) to confirm the endpoint and secret both work,
   independently of waiting for the schedule.
5. `https://<website domain>/cms-build.json` shows `"cms": true`, confirming the website was built
   against this recovered backend.
