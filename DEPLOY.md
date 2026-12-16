# Putting the GEOTITAN globe online

## 0. Quick preview on GitHub Pages (no accounts needed)

The workflow `.github/workflows/pages.yml` builds a server-free version of the site and publishes it at
**https://moredataset.github.io/PermafrostTicker/**. Station data and satellite orbits are fetched by
GitHub Actions and saved next to the site; there is no sign-in on this version.

One-time setup on github.com (repository **PermafrostTicker** → **Settings**):

1. **Pages** (left menu) → **Build and deployment** → **Source**: choose **GitHub Actions**.
2. **Environments** (left menu) → **github-pages** → under **Deployment branches and tags**, click
   **Add deployment branch or tag rule**, type `geotitan-globe`, click **Add rule**.
   (Skip this step once the branch is merged into `main`.)
3. **Actions** tab → **GEOTITAN site on GitHub Pages** → **Run workflow** → pick branch
   `geotitan-globe` → **Run workflow**. After about 3 minutes the site is live at the address above.

Every push re-publishes the site. The hourly refresh of station data starts once the workflow is on
`main` (GitHub only runs schedules from the default branch); until then, re-run step 3 to refresh.

Everything on this version is public: anyone with the address can see it.

---

The GEOTITAN site is a static web app (`web/`) plus a small Cloudflare Worker (`worker/`).
Both deploy together, for free, from this GitHub repository. The old Streamlit dashboard in
`app/` is untouched and keeps running on Streamlit Community Cloud until you retire it.

You need two free accounts: **Cloudflare** (hosting) and **Auth0** (sign-in). Neither needs a
credit card for this. No Cesium account is used.

---

## 1. Cloudflare: put the site online (about 10 minutes)

1. Go to <https://dash.cloudflare.com/sign-up> and create a free account.
2. In the left menu choose **Workers & Pages**, then **Create** (or **Create application**).
3. Choose **Import a repository** (sometimes shown as **Continue with GitHub**). Allow Cloudflare
   to see the `MOREDataset/PermafrostTicker` repository only.
4. Pick `PermafrostTicker`, then fill in:
   - **Project name:** `geotitan`
   - **Build command:** `npm run build`
   - **Deploy command:** `npx wrangler deploy`
   - **Root directory:** leave empty (`/`)
5. Under **Branch control** (or after creating, in **Settings → Build → Branch control**), set the
   **production branch** to `geotitan-globe` while you review. Switch it to `main` after the pull
   request is merged.
6. Click **Deploy**. The first build takes about 2 minutes. Cloudflare then shows the address,
   for example `https://geotitan.<your-name>.workers.dev`. **Send that address to Claude.**

The site now runs in **preview mode**: globe, satellites, public layers and station data work;
the internal active-layer map stays locked until sign-in is set up.

From now on every push to the production branch rebuilds and redeploys the site automatically.

---

## 2. Auth0: set up sign-in (about 10 minutes)

### 2a. Create the tenant
1. Go to <https://auth0.com/signup> and create a free account.
2. When asked for a tenant, pick a name such as `geotitan` and region **US**.

### 2b. Create the application (the website)
1. In the left menu: **Applications → Applications → Create Application**.
2. Name: `GEOTITAN globe`. Type: **Single Page Web Applications**. Click **Create**.
3. Open the **Settings** tab and fill in, using your Cloudflare address from step 1:
   - **Allowed Callback URLs:** `https://geotitan.<your-name>.workers.dev, http://localhost:8787`
   - **Allowed Logout URLs:** same two addresses
   - **Allowed Web Origins:** same two addresses
4. Further down on the same page, under **Refresh Token Rotation**, turn on **Allow Refresh Token Rotation**.
5. Click **Save**.
6. Open the **Connections** tab of this application. Keep **Username-Password-Authentication** on.
   Turn **google-oauth2** off unless you want Google sign-in (it uses Auth0 test keys until you add your own).

### 2c. Create the API (what the website's data calls are checked against)
1. **Applications → APIs → Create API**.
2. Name: `GEOTITAN API`. Identifier: `https://geotitan-api` (exactly this; it is only a name, not a web address).
   Signing algorithm: **RS256**. Click **Create**.
3. In its **Settings** tab, turn on **Allow Offline Access** and click **Save**.

### 2d. Only invited people can sign in
1. **Authentication → Database → Username-Password-Authentication**, turn on **Disable Sign Ups**, save.
2. Add each person under **User Management → Users → Create User** (email + a temporary password
   they can change with "Forgot password").

### 2e. Send Claude two values (they are public, not secrets)
From **Applications → Applications → GEOTITAN globe → Settings**, copy:
- **Domain** (looks like `geotitan.us.auth0.com`)
- **Client ID** (a long string of letters and digits)

Do **not** send the Client Secret; the website does not use it.

Claude puts the two values in `wrangler.jsonc` and pushes. After the automatic redeploy, the
site shows a **Sign in** button and locks the data column to signed-in users.

---

## Where things are

| What | Where |
|---|---|
| Station list, coordinates, open questions | `web/public/data/stations.json` |
| Satellites shown | `web/src/satellite-catalog.js` |
| Layers in each stratum | `web/src/layers.js` |
| Server part (station files, satellite orbits, sign-in check) | `worker/index.js` |
| Auth0 settings | `wrangler.jsonc` → `vars` |
| Internal active-layer raster (never public) | `worker/private/` |

Run it on your own PC (needs Node.js 20 or newer): `npm install`, then `npm run dev`, then open
<http://localhost:8787>. Tests: `npm test`.
