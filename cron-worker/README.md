# Hourly refresh timer (Cloudflare)

GitHub's own scheduler drops most of this repository's hourly runs, so the site sometimes went 3 to 6 hours
without new station data. This small Cloudflare Worker asks GitHub to rebuild the site at 7 minutes past
every hour instead. It is free (Cloudflare's free plan) and runs in the cloud, not on anyone's PC.

It starts a build only if none started in the last 50 minutes, so it never doubles up with a push or with
the old GitHub timer (`.github/workflows/hourly-refresh.yml` on main), which can stay as a backup.

About 10 minutes, on a phone or a computer (a computer is easier for step 3).

## 1. Make a GitHub token that can only start this repository's builds

1. Open https://github.com/settings/personal-access-tokens/new (signed in as MOREDataset).
2. **Token name:** `geotitan-refresh`. **Expiration:** Custom, one year from today. Put a reminder in your calendar.
3. **Repository access:** Only select repositories → **PermafrostTicker**.
4. **Permissions** → Repository permissions → **Actions** → **Read and write**. Leave everything else as it is.
5. **Generate token** and copy it. GitHub shows it only once. Don't paste it in a chat, email or file.

## 2. Make the Cloudflare Worker

1. Sign up or sign in at https://dash.cloudflare.com (free plan).
2. **Workers & Pages** → **Create** → start from the **Hello World** Worker.
3. Name it `geotitan-refresh` → **Deploy**.

## 3. Put the code in

1. Open https://raw.githubusercontent.com/MOREDataset/PermafrostTicker/geotitan-globe/cron-worker/index.js, select all and copy.
2. Back in Cloudflare, on the Worker: **Edit code**. Select everything in the editor, delete it, paste.
3. **Deploy**.

## 4. Give it the token

1. On the Worker: **Settings** → **Variables and Secrets** → **Add**.
2. **Type:** Secret. **Variable name:** `GITHUB_TOKEN`. **Value:** paste the token from step 1.
3. **Deploy** (or Save).

## 5. Set the timer

1. On the Worker: **Settings** → **Trigger events** (or **Triggers**) → **Add** → **Cron Triggers**.
2. Choose **Cron expression** and enter `7 * * * *` (7 minutes past every hour, UTC) → **Add**.
   Cloudflare can take up to 15 minutes to switch it on.

## 6. Check it

Open the Worker's address (shown on its page, like `https://geotitan-refresh.<you>.workers.dev`).
It should say **"GEOTITAN refresh timer is working"** and when the last site build started.

- Adding `/run` to the address starts a build now, unless one started in the last 50 minutes.
- If it says the token is wrong or lacks access, redo step 1 and paste the new token in step 4.
- After an hour or two, GitHub's Actions tab should show a "GEOTITAN site on GitHub Pages" run every hour.

The address shows only build times, never the token. Anyone who finds it can at most start one build per
50 minutes, which is what the timer does anyway.

## For developers

`cron-worker/index.js` has no imports, so it can be pasted as it is. With Wrangler instead of the
dashboard: `cd cron-worker && npx wrangler deploy && npx wrangler secret put GITHUB_TOKEN`
(the cron comes from `wrangler.jsonc`). Tests: `tests/cron-worker.test.js`.
