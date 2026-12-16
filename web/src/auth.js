// Sign-in with Auth0 (Universal Login, authorization code + PKCE). The settings come from the
// Worker (/api/config); when they are missing the site runs in preview mode with no sign-in.
import { createAuth0Client } from "@auth0/auth0-spa-js";

const STATIC = import.meta.env.VITE_STATIC === "1";

let client = null;
let config = { auth: null, preview: true };
let user = null;

export async function initAuth() {
  if (STATIC) return { preview: true, user: null }; // GitHub Pages build: no server, no sign-in
  try {
    const r = await fetch("/api/config");
    if (r.ok) config = await r.json();
  } catch {
    /* static preview without the Worker: stay in preview mode */
  }
  if (!config.auth) return { preview: true, user: null };

  client = await createAuth0Client({
    domain: config.auth.domain,
    clientId: config.auth.clientId,
    authorizationParams: { redirect_uri: window.location.origin, audience: config.auth.audience },
    cacheLocation: "localstorage",
    useRefreshTokens: true,
    useRefreshTokensFallback: true,
  });
  const q = new URLSearchParams(window.location.search);
  if (q.has("code") && q.has("state")) {
    let back = null;
    try {
      back = (await client.handleRedirectCallback())?.appState?.returnTo || null;
    } catch (e) {
      console.warn("sign-in callback failed", e);
    }
    // return to the page (and column or site report) the user signed in from; same site only
    if (typeof back !== "string" || !back.startsWith("/") || back.startsWith("//")) back = window.location.pathname;
    const path = back.split("?")[0];
    if (path !== window.location.pathname && path !== "/" && path !== "/index.html") {
      window.location.replace(back);
      return new Promise(() => {}); // the page is being replaced
    }
    window.history.replaceState({}, document.title, back);
  }
  if (await client.isAuthenticated()) user = await client.getUser();
  return { preview: false, user };
}

export const isPreview = () => !config.auth;
export const signedIn = () => isPreview() || !!user;
export const currentUser = () => user;

export function login() {
  return client?.loginWithRedirect({ appState: { returnTo: window.location.pathname + window.location.search } });
}

export function logout() {
  return client?.logout({ logoutParams: { returnTo: window.location.origin } });
}

export async function token() {
  if (!client || !user) return null;
  try {
    return await client.getTokenSilently();
  } catch {
    return null;
  }
}

/** GET an /api path as JSON, with the sign-in token when there is one. */
export async function api(path, { as = "json" } = {}) {
  const t = await token();
  const r = await fetch(path, { headers: t ? { authorization: `Bearer ${t}` } : {} });
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try {
      msg = (await r.json()).error || msg;
    } catch {
      /* not JSON */
    }
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  return as === "blob" ? r.blob() : as === "text" ? r.text() : r.json();
}
