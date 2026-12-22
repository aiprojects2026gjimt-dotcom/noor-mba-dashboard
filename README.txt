NOOR MBA BUDDY — GITHUB PAGES DASHBOARD
Static HTML/CSS/JavaScript. No new Apps Script project, server, Vercel changes or Meta credentials.

1. Create a separate GitHub repository, e.g. noor-mba-dashboard.
   Upload index.html, style.css and script.js to the root of main.
   Settings > Pages > Deploy from a branch > main > /(root).
2. Google Cloud Console: choose/create a project, enable Google Sheets API.
   Configure Google Auth platform (Branding, Audience, Data Access).
   Use internal audience for eligible Workspace organization, otherwise External
   with Testing and add the authorized staff Google accounts as test users.
   Add scope https://www.googleapis.com/auth/spreadsheets.readonly.
   Create an OAuth client ID of type Web application.
   Authorized JavaScript origin: https://YOUR-USERNAME.github.io
   (origin only, no repository path, no trailing slash).
   Do not add any OAuth client secret to GitHub. No API key is needed.
3. Edit the two CONFIG values at the top of script.js:
   GOOGLE_CLIENT_ID: the OAuth web client ID ending .apps.googleusercontent.com
   SPREADSHEET_ID: ID of your existing Chatbot_Sessions sheet (copy from
   spreadsheet URL /d/ID/edit or SESSION_SPREADSHEET_ID in previous project).
   Keep the Google Sheet's General access Restricted; share only with
   authorized staff Google accounts as Viewer.
4. Commit script.js; open GitHub Pages link and click Connect Google account.
   Consent to read-only Google Sheets access. The read-only scope can read
   Google Sheets available to the account; this app requests the configured sheet only.
5. Use campaign selection, refresh, numeric filters, sorting and Excel download.
   Download exports every matched row. No data is persisted to browser storage.
   Disconnect clears dashboard data; access expires and requires reconnect.
   Demo preview is explicitly labelled and never fetches private records.

Data source tabs: Campaign_Recipients, Chatbot_Sessions, WhatsApp_Events.
The dashboard computes current event-based delivery metrics and joins the latest
session profile by WhatsApp number. Directly linked replies may undercount
responses that lack webhook context. A latest report is not necessarily
a newly generated report for that campaign.
Range filter Confirmed only uses full-range comparison (90%+ is not a
confirmed strictly greater-than-90 match). Possible matches includes overlapping
ranges. Unknown marks excluded. This dashboard is not an assessment-history
database. Google authorization and actual sheet connection must be live-tested.
