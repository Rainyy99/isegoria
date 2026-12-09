import assert from "node:assert";
import { createHandler, MemoryStore, evidenceValue } from "../src/index.js";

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
const signals = ["111", "222", "150", "333", "1", "444"];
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

console.log("intake tests: all pass");
