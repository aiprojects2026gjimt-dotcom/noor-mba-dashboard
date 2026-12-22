GJIMT CHATBOT INTELLIGENCE — VERSION 3 (VERCEL)
================================================
Automatic, read-only Google Sheets access through the existing Vercel
workload identity pool and service account. Staff sign-in uses the
existing Google OAuth Web Client for identity only, not Sheets OAuth.

QUICK DEPLOYMENT
1. Download and extract this ZIP. Open the noor-mba-dashboard GitHub repo:
   https://github.com/aiprojects2026gjimt-dotcom/noor-mba-dashboard
   Keep your working WhatsApp chatbot / Apps Script projects unchanged.
2. Back up existing dashboard files. In api/dashboard.js, verify the
   public CLIENT_ID fallback exactly matches the existing Google Cloud
   OAuth Web Client ID (copy it from Google Cloud if different).
   It was transcribed from the screenshot. No secret is needed.
3. Upload all archive contents at the REPOSITORY ROOT, preserving
   api/dashboard.js inside the api folder (not in another nested
   dashboard folder). Replace index.html, style.css, script.js, README.txt.
   Files package.json, package-lock.json and vercel.json must be at root.
   Commit to the production branch together. The tests folder is optional.
4. The existing Vercel project noor-mba-dashboard should auto-deploy.
   Framework preset: Other. Node.js version: 22.x (set by package.json).
   No custom build command or output directory is needed.
   Wait for deployment to be Ready, then open:
   https://noor-mba-dashboard.vercel.app
   Use this URL, not GitHub Pages. GitHub Pages cannot run the API.
5. Sign in with the existing authorized Google account
   aiprojects2026gjimt@gmail.com. The server verifies Google-signed ID
   tokens, audience, issuer, expiration, email verification, approved
   email and the one-time login nonce. It uses a Secure HttpOnly cookie
   bound to the production hostname.
6. Select an existing connection or click Add chatbot, enter its name
   and spreadsheet ID or full URL. You must share each spreadsheet with:
   gjimt-chatbot-dashboard@noor-mba-dashboard.iam.gserviceaccount.com
   as Viewer. Leave General access Restricted. Keep format on Auto-detect.
   Select another chatbot to load it automatically. Refresh reads updates.

EXISTING 5 VERCEL PRODUCTION VARIABLES (already configured)
GCP_PROJECT_ID=noor-mba-dashboard
GCP_PROJECT_NUMBER=20717963794
GCP_SERVICE_ACCOUNT_EMAIL=gjimt-chatbot-dashboard@noor-mba-dashboard.iam.gserviceaccount.com
GCP_WORKLOAD_IDENTITY_POOL_ID=vercel-dashboard
GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID=vercel

No extra variables required for this version. Optional future overrides:
GOOGLE_CLIENT_ID, DASHBOARD_ALLOWED_EMAILS (comma-separated Gmail or
verified Workspace addresses), DASHBOARD_ORIGIN. If adding new authorized
staff accounts, confirm they're entitled to ALL service-account-shared
sheets. There is no per-sheet staff authorization. Update Google OAuth
test audience if applicable. Do not store client secrets, service account
keys, access tokens, or student records in GitHub.

HOW IT WORKS AND LIMITS
- Vercel production OIDC token -> Google STS -> IAM Credentials -> Google
  service account read-only Sheets token. All Sheets credentials stay on
  the server. No Google Sheets scope is requested from staff in the browser.
- To skip the separate session-secret configuration safely, the app uses
  the Google-signed identity token as its time-limited HttpOnly session.
  Reloads and chatbot switching reuse that session until Google token
  expiration (typically about one hour). Sign in again after expiry.
  It is not a permanent login. Sign out when finished on shared computers.
- Connection metadata (name, ID, tab, mode) is remembered per browser and
  domain in localStorage. The old GitHub Pages browser storage is separate
  from Vercel, so add existing connections again on the Vercel URL once.
  No student records or access tokens are stored in localStorage.
- Auto-detect retains Noor Campaign_Recipients, Chatbot_Sessions and
  WhatsApp_Events analytics and filters. Other schemas use generic record
  views with worksheet selection, numeric/text search/filter and XLSX
  export. Campaign status comes from actual recorded webhook data.
- A very large Google response (over approximately 3.8 MB) is rejected
  with a clear message instead of silently omitting records. Use a smaller
  reporting worksheet if this happens. No spreadsheet write operations.
- API refuses preview/dev deployment, unauthenticated or wrong-origin
  requests. Staff access applies to all files shared with the service
  account. Never grant the service account Editor or broad Drive access.

IF YOU SEE AN ERROR
"Staff sign-in expired": sign in again.
"Origin not permitted": use exactly https://noor-mba-dashboard.vercel.app.
"Unauthorized account": use the approved staff email.
"Invalid client": compare CLIENT_ID in api/dashboard.js with Google Cloud.
"Vercel identity exchange failed": check Team issuer, audience, provider,
and exact production subject in Workload Identity Federation.
"Service account access failed": verify the connected service account's
Workload Identity User binding for the production subject and enabled APIs.
"Google denied access": share that sheet with the service account as Viewer.
"Backend unavailable": confirm the production Vercel deployment contains
api/dashboard.js and the package files. Check Vercel deployment logs.
No need to modify Google Apps Script, the live WhatsApp webhook, or Meta.

TESTING
Syntax checked, dependencies installed, API imported successfully.
Automated backend tests exercise actual JWT signature verification with a
test key, nonce checks, rejected wrong origin and unauthorized/expired
identity, simulated token exchange, read-only service-account scope,
metadata/worksheet requests, and logout. Upstream Google responses are
mocked in tests; no real Google/Vercel account was accessed.
Run npm ci and npm test locally for backend tests. Live authentication and
Google Cloud federation remain to be verified on your Vercel deployment.
A separate simulated DOM test passed sign-in, adding and switching saved
sources, numeric filtering, XLSX download, reload without new sign-in,
sign-out clearing displayed data, and demo campaign analytics.
A full Chromium rendering test was unavailable (browser binary missing).
