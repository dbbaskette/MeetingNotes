# Connecting a Google account (Tasks, Docs and Calendar)

MeetingNotes exports action items to **Google Tasks** and meetings to a
**Google Doc** using your own Google account, and can read your **Google
Calendar** to name recordings (see
[Calendar-aware recording](guide/recording.md#calendar-aware-recording)).
Because these use *your* personal data, Google requires a one-time OAuth
sign-in — there's no API-key shortcut.

MeetingNotes is local-first and isn't a Google-verified app, so you supply
your **own** OAuth client (free, ~10 minutes). This keeps everything under
your control: your project, your account, no shared quota, and tokens that
don't expire weekly.

## 1. Create a Google Cloud project

1. Go to <https://console.cloud.google.com>.
2. Top bar → project dropdown → **New Project**. Name it anything (e.g.
   "MeetingNotes"). Create, then select it.

The project does not have to belong to the account you sign in with. If your
work account is not allowed to create projects, create it with a personal
Google account, choose **External** in step 3, and pick your work account when
you sign in or connect the calendar from MeetingNotes. Whether a work account
may sign in to such an app is your administrator's setting (see step 3).

## 2. Enable the APIs

In **APIs & Services → Library**, enable:

- **Google Tasks API**
- **Google Drive API** (used to create the Google Doc)
- **Google Calendar API**, if you want Google as the calendar source for
  calendar-aware recording

## 3. Configure the OAuth consent screen

**APIs & Services → OAuth consent screen**:

1. User type: **External** → Create.
   - With a work Google Workspace account, if you created the project inside
     your organization you can choose **Internal** instead. Only accounts in
     your organization can then sign in, there is no "unverified app"
     screen and no 7-day expiry, and you can skip the **Test users** and
     **Publish app** items below.
2. Fill in app name + your email where required. Save and continue.
3. **Scopes** → Add:
   - `https://www.googleapis.com/auth/tasks`
   - `https://www.googleapis.com/auth/drive.file`
   - `https://www.googleapis.com/auth/calendar.events.readonly` (read-only
     calendar events, for Google as the calendar source)
4. **Test users** → add your own Google address.
5. Back on the consent-screen overview, **Publish app** → set Publishing
   status to **In production**.
   - This matters: while the publishing status is *Testing*, Google expires
     refresh tokens after 7 days, so you'd have to sign in again every week
     (Tasks and Doc export stop working, and the calendar shows as not
     connected, until you do). Setting it to *In production* — no
     verification needed for your own use — makes your sign-in last. The
     trade-off is a "Google hasn't verified this app" screen at each sign-in;
     that's expected for your own app; click **Advanced → Go to … (unsafe)**
     to continue. (It's *your* app and *your* account.)
   - Work accounts (Google Workspace) may not be allowed to sign in to
     unverified apps at all; that is your administrator's setting. Google
     then shows "Access blocked" when you sign in. An administrator can allow
     your one OAuth client ID (Admin console → Security → API controls → App
     access control); or use the Mac Calendar source instead (add the account
     in System Settings → Internet Accounts).
   - Google's own command-line tools do not avoid this step: `gcloud` can
     sign in to Drive without your own client, but not to Calendar, Tasks or
     Docs.

## 4. Create the OAuth client

**APIs & Services → Credentials → Create credentials → OAuth client ID**:

1. Application type: **Desktop app**.
2. Name it, Create.
3. Copy the **Client ID** and **Client Secret**.

## 5. Sign in from MeetingNotes

1. **Settings → Integrations → Google account**.
2. Paste the Client ID and Client Secret.
3. Click **Sign in with Google**, approve in the browser that opens, and
   return to the app. You should see your connected email.

The **Google Tasks** and **Google Doc** export buttons in a meeting's Export
panel are now enabled.

Google's consent screen lets you untick individual permissions. If you leave
Tasks or Drive unticked, the Google account card says which export was not
allowed, and **Sign in with Google** asks again.

## 6. Connect Google Calendar (optional)

1. **Settings → Recording → Calendar**: turn on **Use my calendar…** and
   choose **Google Calendar (connects to Google directly)**.
2. Click **Connect Google Calendar**, approve read-only calendar access in
   the browser, and return to the app. The setting shows **Connected as
   *you@example.com* — reading your primary calendar**.

Connecting asks only for read-only calendar access; whatever you allowed
earlier (Tasks, Drive) is kept. You can also connect the calendar without
ever signing in from the Integrations card; Tasks and Doc export then stay
off until you do.

## Notes

- **Google Tasks** receives only the action items assigned to **you** (set
  *Settings → Organization → You are…* so MeetingNotes knows which items are yours). The
  export panel shows a 🔒 reminder.
- **Google Doc** exports the full meeting (summary + all action items) into a
  "MeetingNotes" folder in your Drive and returns the Doc link.
- Your refresh token and your client secret are both stored **encrypted**
  via the macOS keychain (Electron `safeStorage`) and are never sent to the
  app window; Settings shows a mask for a saved secret. (Google treats the
  client secret of a Desktop OAuth client as non-confidential, but it is
  encrypted here all the same.)
- Disconnect any time with **Sign out** in Settings → Integrations → Google account.
  Signing out also disconnects Google Calendar. To use a different Google
  account, sign out first: while one account is connected, signing in or
  connecting the calendar with another account is refused and changes nothing.
- With Google as the calendar source, MeetingNotes asks Google only for the
  events on your primary calendar around the time you record. It never
  writes to your calendar, never stores attendee e-mail addresses, and never
  logs event titles or names.
