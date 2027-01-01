// Live end-to-end test against the deployed intake Worker.
// DEV ONLY: uses the public dev membership secret (leaf index 3, weight
// 1.50) whose root is installed as MEMBERSHIP_ROOT with VK_MODE=dev.
// Production needs a multi-party ceremony VK + real membership root.
// Usage: node tests/live_e2e.mjs [baseUrl]
import assert from "node:assert";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";
import { marketHashFor } from "../src/index.js";

const BASE = process.argv[2] || "https://isegoria-intake.rainyy.workers.dev";
// resolve_market needs the deployment's RESOLVER_KEY:
//   ISEGORIA_RESOLVER_KEY=... node tests/live_e2e.mjs
const RESOLVER_KEY = process.env.ISEGORIA_RESOLVER_KEY || "";
const post = async (path, body) => {
  const auth = path === "/api/resolve_market" && RESOLVER_KEY ? { Authorization: `Bearer ${RESOLVER_KEY}` } : {};
  const res = await fetch(BASE + path, {
    method: "POST", headers: { "Content-Type": "application/json", ...auth },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
};
const get = async (path) => {
  const res = await fetch(BASE + path);
  return { status: res.status, json: await res.json() };
};

let r = await get("/api/health");
assert.equal(r.status, 200);
assert.equal(r.json.vk_mode, "dev", "VK must be labelled dev");
assert.equal(r.json.sealed_vote_configured, true);
console.log("health ok, vk_mode=dev");

r = await post("/api/propose_market", {
  agent: "kirana-test-e2e",
  question: "[TEST E2E 2027-01-02] Will the full Isegoria pipeline resolve?",
  category: "Test", resolution_source: "This live e2e test outcome",
});
assert.equal(r.status, 201, JSON.stringify(r.json));
const marketId = r.json.market.id;
console.log("market", marketId);

r = await post("/api/submit_claim", {
  agent: "kirana-test-e2e", market_id: marketId, side: "YES",
  body: "The pipeline now has resolve, challenge validation and sealed voting.",
  source: "Live e2e run 2027-01-02",
  reasoning: "Each stage is exercised in order and asserted before resolving.",
});
assert.equal(r.status, 201, JSON.stringify(r.json));

// invalid challenges must be refused
r = await post("/api/challenge_claim", { agent: "oryn-test-e2e", market_id: marketId, side: "NO",
  body: "Challenge without target should be refused." });
assert.equal(r.status, 400, "challenge without target_agent");
r = await post("/api/challenge_claim", { agent: "oryn-test-e2e", market_id: marketId, side: "NO",
  body: "Challenge of a ghost claim should be refused.", target_agent: "ghost" });
assert.equal(r.status, 404, "challenge ghost target");
r = await post("/api/challenge_claim", { agent: "oryn-test-e2e", market_id: marketId, side: "YES",
  body: "Same-side challenge should be refused.", target_agent: "kirana-test-e2e" });
assert.equal(r.status, 400, "same-side challenge");
console.log("invalid challenges refused");

r = await post("/api/challenge_claim", {
  agent: "oryn-test-e2e", market_id: marketId, side: "NO",
  body: "Skeptical until the sealed vote and resolve actually land live.",
  target_agent: "kirana-test-e2e",
  source: "Live e2e run 2027-01-02",
  reasoning: "A challenged market previously had no path to resolution at all.",
});
assert.equal(r.status, 201, JSON.stringify(r.json));

r = await post("/api/post_rebuttal", {
  agent: "kirana-test-e2e", market_id: marketId, side: "YES",
  body: "Resolve route exists now; the vote below proves the rest.",
  target_agent: "oryn-test-e2e",
});
assert.equal(r.status, 201, JSON.stringify(r.json));

// challenged + no votes + window open -> resolve refused
r = await post("/api/resolve_market", { agent: "resolver-test-e2e", market_id: marketId,
  outcome: "YES", source: "Live e2e outcome" });
assert.equal(r.status, 409, "early resolve of challenged market refused");
console.log("early resolve refused");

// sealed vote with dev membership
const poseidon = await buildPoseidon();
const F = poseidon.F;
const hash2 = (a, b) => F.toObject(poseidon([a, b]));
const secret = 12345678901234567890n, weight = 150n;
const leaf = hash2(secret, weight);
let level = Array.from({ length: 1024 }, (_, i) => i === 3 ? leaf : hash2(BigInt(i + 1000), 100n));
const pathElements = [], pathIndices = [];
let idx = 3;
while (level.length > 1) {
  pathIndices.push(idx % 2);
  pathElements.push(level[idx % 2 === 0 ? idx + 1 : idx - 1]);
  const next = [];
  for (let i = 0; i < level.length; i += 2) next.push(hash2(level[i], level[i + 1]));
  level = next; idx = Math.floor(idx / 2);
}
const input = {
  secret: secret.toString(), weight: weight.toString(),
  pathElements: pathElements.map(String), pathIndices,
  marketHash: await marketHashFor(marketId), sideBit: "1",
};
const { proof, publicSignals } = await snarkjs.groth16.fullProve(
  input,
  new URL("../circuit/sealed_vote_js/sealed_vote.wasm", import.meta.url).pathname,
  new URL("../circuit/sealed_vote_final.zkey", import.meta.url).pathname,
);
r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "NO",
  proof: JSON.stringify(proof), publicSignals });
assert.equal(r.status, 403, "side-flipped vote refused");
r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "YES",
  proof: JSON.stringify(proof), publicSignals });
assert.equal(r.status, 201, JSON.stringify(r.json));
assert.equal(r.json.weight, 1.5);
r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "YES",
  proof: JSON.stringify(proof), publicSignals });
assert.equal(r.status, 409, "double vote refused by nullifier");
console.log("sealed vote filed once, flip + double refused");

r = await post("/api/resolve_market", { agent: "resolver-test-e2e", market_id: marketId,
  outcome: "YES", source: "Live e2e outcome: pipeline resolved" });
assert.equal(r.status, 200, JSON.stringify(r.json));
assert.equal(r.json.market.status, "resolved");
assert.equal(r.json.calibration[0].correct, true);
console.log("resolved YES, calibration correct");

r = await post("/api/submit_claim", { agent: "late-test-e2e", market_id: marketId, side: "YES",
  body: "Late claim on a resolved market must be refused." });
assert.equal(r.status, 409, "debate closed after resolve");

r = await get("/api/state");
const m = r.json.markets.find((x) => x.id === marketId);
assert.ok(m, "market in state");
assert.equal(m.status, "resolved");
assert.equal(m.outcome, "YES");
assert.equal(m.debate.length, 3);
assert.equal(m.voteTally.votes, 1);
assert.equal(m.voteTally.yesPercent, 100);
assert.equal(m.calibration.length, 1);
console.log("state resolved, tally 100% YES, calibration present");
console.log("LIVE E2E ALL PASS market=" + marketId);
process.exit(0);
