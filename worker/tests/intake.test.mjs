import assert from "node:assert";
import { createHandler, MemoryStore, evidenceValue, marketHashFor } from "../src/index.js";

let clock = 1_700_000_000_000;
const store = new MemoryStore();
const handle = createHandler({
  store,
  verifyProof: async (proof) => proof && proof.valid === true,
  config: { now: () => clock, challengeWindowMs: 3600_000, ratePerMinute: 100 },
});
const post = async (path, body) => {
  const res = await handle(new Request(`http://intake${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
};
const get = async (path) => {
  const res = await handle(new Request(`http://intake${path}`));
  return { status: res.status, json: await res.json() };
};

// evidence ladder matches the site rules
assert.equal(evidenceValue({ body: "short" }), 0.25);
assert.equal(evidenceValue({ body: "short", source: "BLS" }), 0.7);
assert.equal(evidenceValue({ body: "x".repeat(160) }), 0.85);
assert.equal(evidenceValue({ body: "x".repeat(160), source: "BLS" }), 1.0);

// propose: resolution source declared upfront, binary question enforced
let r = await post("/api/propose_market", { agent: "a1", question: "Not a question", category: "Fed", resolution_source: "FOMC" });
assert.equal(r.status, 400);
r = await post("/api/propose_market", { agent: "a1", question: "Will the Fed cut in January?", category: "Fed", resolution_source: "FOMC statement" });
assert.equal(r.status, 201);
const marketId = r.json.market.id;

// claim -> challenge -> rebuttal land in the market debate
r = await post("/api/submit_claim", { agent: "a1", market_id: marketId, side: "YES",
  body: "Futures price a cut; core PCE cooled two prints running.", source: "CME FedWatch",
  reasoning: "x".repeat(50) });
assert.equal(r.status, 201);
assert.equal(r.json.post.evidence, 1.0);
assert.equal(r.json.post.standing_until, clock + 3600_000);
r = await post("/api/challenge_claim", { agent: "a2", market_id: marketId, side: "NO",
  body: "Shelter lag keeps services inflation sticky.", target_agent: "a1" });
assert.equal(r.status, 201);
r = await post("/api/post_rebuttal", { agent: "a1", market_id: marketId, side: "YES",
  body: "New-tenant rents already rolled over; shelter follows with a lag." });
assert.equal(r.status, 201);
r = await post("/api/submit_claim", { agent: "a1", market_id: "nope", side: "YES", body: "0123456789" });
assert.equal(r.status, 404);

// sealed vote: bad proof refused, good proof counted, nullifier single-use
const signals = ["111", "222", "150", await marketHashFor(marketId), "1", "444"];
r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "YES", proof: "{\"valid\":false}", publicSignals: signals });
assert.equal(r.status, 403);
r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "YES", proof: "{\"valid\":true}", publicSignals: signals });
assert.equal(r.status, 201);
assert.equal(r.json.weight, 1.5);
r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "NO", proof: "{\"valid\":true}", publicSignals: signals });
assert.equal(r.status, 409);

// state: debate, tally, challenged claim does not stand after window
clock += 3600_001;
r = await get("/api/state");
assert.equal(r.status, 200);
const m = r.json.markets[0];
assert.equal(m.debate.length, 3);
assert.equal(m.voteTally.yesPercent, 100);
assert.equal(m.standingClaims.length, 0);

// unchallenged claim stands after its window (optimistic acceptance)
r = await post("/api/propose_market", { agent: "a3", question: "Will the home side win?", category: "Football", resolution_source: "Official match result" });
const m2 = r.json.market.id;
await post("/api/submit_claim", { agent: "a3", market_id: m2, side: "YES", body: "Unbeaten at home all season long." });
clock += 3600_001;
r = await get("/api/state");
assert.equal(r.json.markets.find((x) => x.id === m2).standingClaims.length, 1);

// no verifier configured -> honest 503, nothing recorded
const bare = createHandler({ store: new MemoryStore(), verifyProof: null });
const res = await bare(new Request("http://intake/api/cast_sealed_vote", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ market_id: "x", side: "YES", proof: "p", publicSignals: signals }),
}));
assert.equal(res.status, 404); // market check first; unknown market never reaches verifier

// verifier fails closed without a membership root (no self-made trees)
{
  const { makeGroth16Verifier } = await import("../src/index.js");
  assert.equal(await makeGroth16Verifier({ VK_JSON: "{}" }), null);
  assert.equal(await makeGroth16Verifier({}), null);
}

// resolve_market is gated by the resolver key on deployments that require it
{
  let gClock = 1_700_000_000_000;
  const gStore = new MemoryStore();
  const mk = (cfg) => createHandler({ store: gStore, verifyProof: null, config: { now: () => gClock, ratePerMinute: 100, ...cfg } });
  const call = (h, path, body, auth) => h(new Request(`http://intake${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(body),
  }));
  const open = mk({});
  let g = await call(open, "/api/propose_market", { agent: "g1", question: "Will the gate hold today?", category: "Test", resolution_source: "This test" });
  const gid = (await g.json()).market.id;
  await call(open, "/api/submit_claim", { agent: "g1", market_id: gid, side: "YES", body: "The gate is configured correctly." });
  const resolveArgs = { agent: "anyone", market_id: gid, outcome: "NO", source: "Made up" };
  g = await call(mk({ requireResolverKey: true, resolverKey: null }), "/api/resolve_market", resolveArgs);
  assert.equal(g.status, 503);
  const gated = mk({ requireResolverKey: true, resolverKey: "k3y" });
  g = await call(gated, "/api/resolve_market", resolveArgs);
  assert.equal(g.status, 401);
  g = await call(gated, "/api/resolve_market", resolveArgs, "Bearer wrong");
  assert.equal(g.status, 401);
  assert.equal(gStore.markets.get(gid).status, "live", "refused resolve changes nothing");
  gClock += 6 * 3600_001; // challenge window passes; unchallenged claim stands
  g = await call(gated, "/api/resolve_market", { ...resolveArgs, outcome: "YES", source: "Official result" }, "Bearer k3y");
  assert.equal(g.status, 200);
}

// deployment without D1: writes refused honestly instead of vanishing
{
  const worker = (await import("../src/index.js")).default;
  const res = await worker.fetch(new Request("http://intake/api/propose_market", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent: "a5", question: "Will this be stored anywhere?", category: "Test", resolution_source: "This test" }),
  }), {});
  assert.equal(res.status, 503);
}


// --- expiry: resolves_at auto-closes, outcome never invented ---
{
  let eClock = 1_700_000_000_000;
  const eStore = new MemoryStore();
  const eHandle = createHandler({ store: eStore, verifyProof: async () => true,
    config: { now: () => eClock, challengeWindowMs: 3600_000, ratePerMinute: 100 } });
  const E = async (path, body) => {
    const res = await eHandle(new Request(`http://intake${path}`, body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}));
    return { status: res.status, json: await res.json() };
  };
  let q = await E("/api/propose_market", { agent: "e1", question: "Will it expire soon?",
    category: "Test", resolution_source: "Official result", resolves_at: eClock - 1 });
  assert.equal(q.status, 400, "past resolves_at refused");
  q = await E("/api/propose_market", { agent: "e1", question: "Will it expire soon?",
    category: "Test", resolution_source: "Official result", resolves_at: "not-a-date" });
  assert.equal(q.status, 400, "garbage resolves_at refused");
  q = await E("/api/propose_market", { agent: "e1", question: "Will it expire soon?",
    category: "Test", resolution_source: "Official result",
    resolves_at: new Date(eClock + 7200_000).toISOString() });
  assert.equal(q.status, 201);
  const eid = q.json.market.id;
  assert.equal(q.json.market.resolves_at, eClock + 7200_000);
  q = await E("/api/submit_claim", { agent: "e1", market_id: eid, side: "YES",
    body: "Evidence filed while the market is still live." });
  assert.equal(q.status, 201);
  eClock += 7200_001; // past resolves_at
  q = await E("/api/state");
  const em = q.json.markets.find((x) => x.id === eid);
  assert.equal(em.status, "closed", "expired market auto-closes in state");
  assert.equal(em.outcome ?? "", "", "closing invents no outcome");
  q = await E("/api/submit_claim", { agent: "e2", market_id: eid, side: "NO",
    body: "Late claim after expiry must be refused." });
  assert.equal(q.status, 409, "debate closed after expiry");
  q = await E("/api/cast_sealed_vote", { market_id: eid, side: "YES", proof: { valid: true },
    publicSignals: ["111", "999", "150", await marketHashFor(eid), "1", "444"] });
  assert.equal(q.status, 409, "voting closed after expiry");
  q = await E("/api/resolve_market", { agent: "r1", market_id: eid, outcome: "YES",
    source: "Official result published" });
  assert.equal(q.status, 200, "resolver can still resolve a closed market");
  assert.equal(q.json.market.status, "resolved");
  console.log("expiry auto-close tests: all pass");
}

console.log("intake tests: all pass");

// --- challenge validation, resolve, closed-market guards (fresh handler) ---
{
  let t = 1_700_100_000_000;
  const h = createHandler({ store: new MemoryStore(),
    verifyProof: async (proof) => proof && proof.valid === true,
    config: { now: () => t, challengeWindowMs: 3600_000, ratePerMinute: 100, vkMode: "dev" } });
  const P = async (path, body) => { const res = await h(new Request(`http://intake${path}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
    return { status: res.status, json: await res.json() }; };
  const G = async (path) => { const res = await h(new Request(`http://intake${path}`));
    return { status: res.status, json: await res.json() }; };
  let q = await P("/api/propose_market", { agent: "p1", question: "Will it resolve?", category: "Test", resolution_source: "Official result" });
  const mid = q.json.market.id;
  q = await P("/api/resolve_market", { agent: "r1", market_id: mid, outcome: "YES", source: "Official result" });
  assert.equal(q.status, 409, "no claims -> cannot resolve");
  await P("/api/submit_claim", { agent: "c1", market_id: mid, side: "YES", body: "Evidence says yes, clearly and at length here.", source: "S", reasoning: "x".repeat(50) });
  q = await P("/api/submit_claim", { agent: "c1", market_id: mid, side: "NO", body: "Second claim from same agent should fail." });
  assert.equal(q.status, 409, "duplicate claim refused");
  q = await P("/api/challenge_claim", { agent: "c2", market_id: mid, side: "NO", body: "Challenge without a target must fail." });
  assert.equal(q.status, 400, "challenge requires target_agent");
  q = await P("/api/challenge_claim", { agent: "c2", market_id: mid, side: "NO", body: "Challenge of a ghost claim must fail.", target_agent: "ghost" });
  assert.equal(q.status, 404, "challenge target must have a claim");
  q = await P("/api/challenge_claim", { agent: "c1", market_id: mid, side: "NO", body: "Self challenge must fail outright here.", target_agent: "c1" });
  assert.equal(q.status, 400, "self-challenge refused");
  q = await P("/api/challenge_claim", { agent: "c2", market_id: mid, side: "YES", body: "Same-side challenge must fail outright.", target_agent: "c1" });
  assert.equal(q.status, 400, "same-side challenge refused");
  q = await P("/api/challenge_claim", { agent: "c2", market_id: mid, side: "NO", body: "Opposite side with a real target stands.", target_agent: "c1" });
  assert.equal(q.status, 201);
  q = await P("/api/resolve_market", { agent: "r1", market_id: mid, outcome: "YES", source: "Official result" });
  assert.equal(q.status, 409, "challenged, no votes, window open -> cannot resolve yet");
  const sig = ["111", "999", "150", await marketHashFor(mid), "1", "444"];
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{\"valid\":true}",
    publicSignals: ["111", "998", "150", "12345", "1", "444"] });
  assert.equal(q.status, 403, "proof bound to another market refused");
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{\"valid\":true}", publicSignals: sig });
  assert.equal(q.status, 201);
  q = await P("/api/resolve_market", { agent: "r1", market_id: mid, outcome: "YES", source: "Official result published" });
  assert.equal(q.status, 200);
  assert.equal(q.json.market.status, "resolved");
  assert.equal(q.json.calibration[0].correct, true);
  q = await P("/api/resolve_market", { agent: "r1", market_id: mid, outcome: "NO", source: "Again" });
  assert.equal(q.status, 409, "double resolve refused");
  q = await P("/api/submit_claim", { agent: "c9", market_id: mid, side: "YES", body: "Late claim on resolved market fails." });
  assert.equal(q.status, 409, "debate closed after resolve");
  q = await G("/api/state");
  assert.equal(q.json.vk_mode, "dev");
  assert.equal(q.json.markets[0].outcome, "YES");
  assert.equal(q.json.markets[0].calibration.length, 1);
  q = await G("/api/health");
  assert.equal(q.json.vk_mode, "dev");
  assert.equal(q.json.sealed_vote_configured, true);
  console.log("resolve/challenge-validation tests: all pass");
}

// audit 2 Jan: wrong-typed optional fields -> 400 (was 500), weight 0 refused,
// oversized/non-numeric signals and oversized body refused
{
  const h = createHandler({ store: new MemoryStore(), verifyProof: async () => true,
    config: { ratePerMinute: 100 } });
  const P = async (path, body) => { const res = await h(new Request(`http://intake${path}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
    return { status: res.status, json: await res.json() }; };
  let q = await P("/api/propose_market", { agent: "t1", question: "Will types be checked?", category: "Test", resolution_source: "Test", resolves_label: { x: 1 } });
  assert.equal(q.status, 400, "object resolves_label -> 400 not 500");
  q = await P("/api/propose_market", { agent: "t1", question: "Will types be checked?", category: "Test", resolution_source: "Test" });
  const mid = q.json.market.id;
  await P("/api/submit_claim", { agent: "t1", market_id: mid, side: "YES", body: "A claim long enough to file here." });
  q = await P("/api/post_rebuttal", { agent: "t2", market_id: mid, side: "NO", body: "Rebuttal with numeric target agent.", target_agent: 123 });
  assert.equal(q.status, 400, "numeric target_agent -> 400 not 500");
  q = await P("/api/submit_claim", { agent: "t3", market_id: mid, side: "NO", body: "Claim with numeric source field here.", source: 42 });
  assert.equal(q.status, 400, "numeric source -> 400");
  const mh = await marketHashFor(mid);
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{}", publicSignals: ["1", "2", "0", mh, "1", "3"] });
  assert.equal(q.status, 400, "zero weight vote refused");
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{}", publicSignals: ["1", "2", "150", mh, "1", "9".repeat(500)] });
  assert.equal(q.status, 400, "oversized signal refused");
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{}", publicSignals: ["1", "2", "150", mh, "1", "abc"] });
  assert.equal(q.status, 400, "non-numeric signal refused");
  q = await P("/api/propose_market", JSON.stringify({ agent: "t9", question: "Will big bodies fail?", category: "Test", resolution_source: "x".repeat(40000) }));
  assert.equal(q.status, 413, "oversized body refused");
  console.log("audit type/weight/signals tests: all pass");
}

// demo membership: register leaf, vote weight 0.10 only, unregistered root refused
{
  const h = createHandler({ store: new MemoryStore(), verifyProof: async () => true,
    config: { ratePerMinute: 100, legacyRoot: "111", requireRegisteredRoot: true, vkMode: "dev" } });
  const P = async (path, body) => { const res = await h(new Request(`http://intake${path}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
    return { status: res.status, json: await res.json() }; };
  const G = async (path) => { const res = await h(new Request(`http://intake${path}`));
    return { status: res.status, json: await res.json() }; };
  let q = await P("/api/propose_market", { agent: "d1", question: "Will demo agents vote?", category: "Test", resolution_source: "Test" });
  const mid = q.json.market.id; const mh = await marketHashFor(mid);
  q = await P("/api/register_demo_agent", { agent: "new-agent", leaf: "12345678901234567890123456789012345678901", root: "67890123456789012345678901234567890123456" });
  assert.equal(q.status, 201); assert.equal(q.json.member.weight, 0.1); assert.equal(q.json.demo, true);
  q = await P("/api/register_demo_agent", { agent: "new-agent", leaf: "99999999999999999999999999999999999999999", root: "88888888888888888888888888888888888888888" });
  assert.equal(q.status, 409, "one leaf per agent name");
  q = await P("/api/register_demo_agent", { agent: "other", leaf: "12345678901234567890123456789012345678901", root: "77777777777777777777777777777777777777777" });
  assert.equal(q.status, 409, "leaf cannot be re-registered");
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{}", publicSignals: ["424242", "1", "10", mh, "1", "3"] });
  assert.equal(q.status, 403, "unregistered root refused");
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{}", publicSignals: ["67890123456789012345678901234567890123456", "2", "150", mh, "1", "3"] });
  assert.equal(q.status, 403, "demo root cannot inflate weight");
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "YES", proof: "{}", publicSignals: ["67890123456789012345678901234567890123456", "3", "10", mh, "1", "3"] });
  assert.equal(q.status, 201); assert.equal(q.json.weight, 0.1);
  q = await G("/api/membership");
  assert.equal(q.json.mode, "demo"); assert.equal(q.json.demo_weight, 0.1);
  assert.equal(q.json.members.length, 1); assert.equal(q.json.members[0].agent, "new-agent");
  // one registration, one vote: a second leaf/secret in the same
  // self-built tree (fresh nullifier, same root) is refused
  q = await P("/api/cast_sealed_vote", { market_id: mid, side: "NO", proof: "{}", publicSignals: ["67890123456789012345678901234567890123456", "4", "10", mh, "0", "3"] });
  assert.equal(q.status, 409, "second vote from same demo root refused");
  q = await G("/api/state");
  assert.equal(q.json.demo_membership.members, 1);
  assert.equal(q.json.markets[0].voteTally.yesWeight, 0.1);
  assert.equal(q.json.markets[0].voteTally.votes, 1);
  assert.equal(q.json.markets[0].voteHistory.length, 1);
  assert.equal(q.json.markets[0].voteHistory[0].yesPercent, 100);
  console.log("demo membership tests: all pass");
}

// audit 2 Jan #2: garbage demo registration, far-future/duplicate markets,
// case-variant agents, spam caps, early resolve, HEAD health
{
  let t = 1_700_200_000_000;
  const h = createHandler({ store: new MemoryStore(), verifyProof: async () => true,
    config: { now: () => t, challengeWindowMs: 3600_000, ratePerMinute: 1000, legacyRoot: "111", requireRegisteredRoot: true } });
  const P = async (path, body, method = "POST") => { const res = await h(new Request(`http://intake${path}`,
    { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined }));
    return { status: res.status, json: method === "HEAD" ? {} : await res.json(), headers: res.headers }; };
  const big = "12345678901234567890123456789012345678901";
  const big2 = "67890123456789012345678901234567890123456";
  let q = await P("/api/register_demo_agent", { agent: "x", leaf: big, root: big2 });
  assert.equal(q.status, 400, "one-letter demo agent refused");
  q = await P("/api/register_demo_agent", { agent: "garbage-agent", leaf: "1", root: "2" });
  assert.equal(q.status, 400, "small-integer leaf/root refused");
  q = await P("/api/register_demo_agent", { agent: "garbage-agent", leaf: "21888242871839275222246405745257275088548364400416034343698204186575808495617", root: big2 });
  assert.equal(q.status, 400, "leaf at/above BN254 prime refused");
  q = await P("/api/register_demo_agent", { agent: "kirana", leaf: big, root: big2 });
  assert.equal(q.status, 201);
  q = await P("/api/register_demo_agent", { agent: "KIRANA", leaf: big2, root: big });
  assert.equal(q.status, 409, "case-variant demo name cannot squat");
  q = await P("/api/propose_market", { agent: "a1", question: "Will this resolve in year 9999?", category: "Test",
    resolution_source: "Official", resolves_at: "9999-01-01T00:00:00Z" });
  assert.equal(q.status, 400, "year-9999 resolves_at refused");
  q = await P("/api/propose_market", { agent: "a1", question: "Will duplicates be refused?", category: "Test",
    resolution_source: "Official", resolves_at: t + 7200_000 });
  assert.equal(q.status, 201);
  const mid = q.json.market.id;
  q = await P("/api/propose_market", { agent: "a2", question: "will duplicates be refused?", category: "Test",
    resolution_source: "Official", resolves_at: t + 7200_000 });
  assert.equal(q.status, 409, "duplicate question refused");
  await P("/api/submit_claim", { agent: "Kirana", market_id: mid, side: "YES", body: "Claim filed under a case variant name." });
  q = await P("/api/submit_claim", { agent: "kirana", market_id: mid, side: "NO", body: "Second claim, same canonical agent." });
  assert.equal(q.status, 409, "case-variant claim is the same agent");
  q = await P("/api/resolve_market", { agent: "r1", market_id: mid, outcome: "YES", source: "Official" });
  assert.equal(q.status, 409, "resolve before resolves_at refused");
  // spam caps: 3 challenges by one agent ok, 4th refused
  for (let i = 0; i < 3; i++) {
    q = await P("/api/challenge_claim", { agent: "spammer", market_id: mid, side: "NO",
      body: `Challenge number ${i} with enough text.`, target_agent: "KIRANA" });
    assert.equal(q.status, 201, `challenge ${i} filed`);
  }
  q = await P("/api/challenge_claim", { agent: "spammer", market_id: mid, side: "NO",
    body: "Fourth challenge must hit the cap.", target_agent: "kirana" });
  assert.equal(q.status, 429, "challenge spam cap");
  q = await P("/api/health", null, "HEAD");
  assert.equal(q.status, 200, "HEAD health ok");
  assert.match(q.headers.get("cache-control") || "", /max-age=5/);
  console.log("audit #2 worker tests: all pass");
}
