// GEOTITAN hourly refresh timer: a Cloudflare Worker that starts the GitHub Pages build every hour.
//
// GitHub's own scheduler drops most scheduled runs on this repository (on 20-21 Dec 2026 the site was
// rebuilt only every 3 to 6 hours), so a Cloudflare Cron Trigger asks for the build instead.
// It starts a build only when none started in the last 50 minutes, the same rule as
// .github/workflows/hourly-refresh.yml on main, so the two can run side by side without doubling builds.
//
// One file, no imports and only the default export (Cloudflare treats other exports as entry points): it can be pasted into the Cloudflare dashboard editor as it is.
// Needs one secret, GITHUB_TOKEN: a fine-grained GitHub token for this repository only, with
// "Actions: Read and write". Steps for setting it up: cron-worker/README.md.
//
// Opening the Worker's address in a browser shows when the last build started (no secrets shown).
// Opening <address>/run does what the timer does: starts a build unless one started in the last 50 minutes.

const REPO = "MOREDataset/PermafrostTicker";
const WORKFLOW = "pages.yml";
const BRANCH = "geotitan-globe";
const GAP_MIN = 50;

const API = "https://api.github.com";

function headers(token) {
  return {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "x-github-api-version": "2022-11-28",
    "user-agent": "geotitan-refresh-timer", // GitHub refuses requests without one
  };
}

/** When the latest Pages build on the site branch started (Date), or null if there is none. */
async function lastBuild(token, fetchFn = fetch) {
  const url = `${API}/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?branch=${BRANCH}&per_page=1`;
  const r = await fetchFn(url, { headers: headers(token) });
  if (!r.ok) throw new Error(`GitHub said ${r.status} when asked for the last build${hint(r.status)}`);
  const j = await r.json();
  const t = j.workflow_runs?.[0]?.created_at;
  return t ? new Date(t) : null;
}

function hint(status) {
  if (status === 401) return " (the GITHUB_TOKEN secret is wrong or has expired)";
  if (status === 403 || status === 404) return " (the token needs this repository and Actions: Read and write)";
  return "";
}

/**
 * Start the Pages build unless one started in the last GAP_MIN minutes.
 * Returns { started, last, minutesAgo, message }.
 */
async function refresh(token, now = new Date(), fetchFn = fetch) {
  if (!token) throw new Error("The GITHUB_TOKEN secret is not set on this Worker.");
  const last = await lastBuild(token, fetchFn);
  const minutesAgo = last ? Math.round((now - last) / 60000) : null;
  if (last && minutesAgo < GAP_MIN) {
    return { started: false, last, minutesAgo, message: `A build started ${minutesAgo} min ago; nothing to do.` };
  }
  const r = await fetchFn(`${API}/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    headers: { ...headers(token), "content-type": "application/json" },
    body: JSON.stringify({ ref: BRANCH }),
  });
  if (r.status !== 204 && !r.ok) throw new Error(`GitHub said ${r.status} when asked to start the build${hint(r.status)}`);
  return { started: true, last, minutesAgo, message: "Started a site build. It takes about 10 minutes." };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      refresh(env.GITHUB_TOKEN, new Date(event.scheduledTime)).then(
        (r) => console.log(r.message),
        (e) => {
          console.error(e.message);
          throw e; // shows the run as failed in the Worker's logs
        },
      ),
    );
  },

  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    try {
      if (path === "/run") return text((await refresh(env.GITHUB_TOKEN)).message);
      if (path !== "/") return text("Not found.", 404);
      if (!env.GITHUB_TOKEN) return text("The GITHUB_TOKEN secret is not set on this Worker yet.", 500);
      const last = await lastBuild(env.GITHUB_TOKEN);
      const ago = last ? `${Math.round((Date.now() - last) / 60000)} min ago (${last.toISOString().slice(0, 16)} UTC)` : "never";
      return text(`GEOTITAN refresh timer is working.\nLast site build started: ${ago}.\nThe timer starts one each hour.`);
    } catch (e) {
      return text(`Problem: ${e.message}`, 502);
    }
  },
};

const text = (body, status = 200) =>
  new Response(body + "\n", { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
