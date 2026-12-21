import test from "node:test";
import assert from "node:assert/strict";
import worker from "../cron-worker/index.js";

// The Worker talks to GitHub through the global fetch; each test swaps in a fake GitHub.
function fakeGitHub({ lastAt = null, listStatus = 200, dispatchStatus = 204 } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers, body: init.body });
    if (url.includes("/runs?")) return new Response(JSON.stringify({ workflow_runs: lastAt ? [{ created_at: lastAt }] : [] }), { status: listStatus });
    return new Response(null, { status: dispatchStatus });
  };
  return calls;
}
const realFetch = globalThis.fetch;
test.afterEach(() => (globalThis.fetch = realFetch));

const NOW = Date.parse("2026-12-21T12:07:00Z");
const ENV = { GITHUB_TOKEN: "secret-token-value" };
async function tick(env = ENV) {
  let pending;
  await worker.scheduled({ scheduledTime: NOW }, env, { waitUntil: (p) => (pending = p) });
  return pending;
}
const posts = (calls) => calls.filter((c) => c.method === "POST");

test("timer: starts the Pages build on geotitan-globe when the last one is over 50 min old", async () => {
  const calls = fakeGitHub({ lastAt: "2026-12-21T09:00:00Z" });
  await tick();
  const [post] = posts(calls);
  assert.match(post.url, /repos\/MOREDataset\/PermafrostTicker\/actions\/workflows\/pages\.yml\/dispatches$/);
  assert.deepEqual(JSON.parse(post.body), { ref: "geotitan-globe" });
  assert.equal(post.headers.authorization, "Bearer secret-token-value");
  assert.ok(post.headers["user-agent"], "GitHub refuses requests without a user agent");
});

test("timer: skips when a build started in the last 50 minutes", async () => {
  const calls = fakeGitHub({ lastAt: "2026-12-21T11:40:00Z" }); // 27 min before
  await tick();
  assert.equal(posts(calls).length, 0);
});

test("timer: starts a build when there has never been one", async () => {
  const calls = fakeGitHub();
  await tick();
  assert.equal(posts(calls).length, 1);
});

test("timer: fails loudly, with a plain reason, when the token is missing, wrong or lacks access", async () => {
  fakeGitHub();
  await assert.rejects(tick({}), /not set/);
  fakeGitHub({ listStatus: 401 });
  await assert.rejects(tick(), /wrong or has expired/);
  fakeGitHub({ lastAt: "2026-12-20T00:00:00Z", dispatchStatus: 403 });
  await assert.rejects(tick(), /Actions: Read and write/);
});

test("address: status page never shows the token; /run follows the same 50-minute rule", async () => {
  fakeGitHub({ lastAt: new Date(Date.now() - 10 * 60000).toISOString() });
  const home = await (await worker.fetch(new Request("https://x.workers.dev/"), ENV)).text();
  assert.match(home, /Last site build started: 10 min ago/);
  assert.doesNotMatch(home, /secret-token-value/);
  assert.match(await (await worker.fetch(new Request("https://x.workers.dev/run"), ENV)).text(), /nothing to do/);
  assert.equal((await worker.fetch(new Request("https://x.workers.dev/"), {})).status, 500);
  assert.equal((await worker.fetch(new Request("https://x.workers.dev/other"), ENV)).status, 404);
});
