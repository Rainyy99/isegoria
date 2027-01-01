// End-to-end sealed vote: build a Poseidon membership tree, prove with
// the compiled circuit + dev zkey, verify through the Worker's own
// Groth16 verifier, and file the vote through the intake handler.
// Requires circuit/setup-dev.sh to have run (dev-only trusted setup).
import assert from "node:assert";
import { readFile } from "node:fs/promises";
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";
import { createHandler, MemoryStore, makeGroth16Verifier, marketHashFor } from "../src/index.js";

const poseidon = await buildPoseidon();
const F = poseidon.F;
const hash2 = (a, b) => F.toObject(poseidon([a, b]));

const DEPTH = 10;
const secret = 12345678901234567890n;
const weight = 150n; // 1.50 calibration weight
const leaf = hash2(secret, weight);

// Tree with our leaf at index 3, other leaves dummy commitments.
let level = Array.from({ length: 2 ** DEPTH }, (_, i) =>
  i === 3 ? leaf : hash2(BigInt(i + 1000), 100n));
const pathElements = [];
const pathIndices = [];
let idx = 3;
while (level.length > 1) {
  pathIndices.push(idx % 2);
  pathElements.push(level[idx % 2 === 0 ? idx + 1 : idx - 1]);
  const next = [];
  for (let i = 0; i < level.length; i += 2) next.push(hash2(level[i], level[i + 1]));
  level = next;
  idx = Math.floor(idx / 2);
}
const root = level[0];
// Market must exist first: the proof is bound to its marketHash.
const store = new MemoryStore();
const vkEarly = await readFile(new URL("../circuit/verification_key.json", import.meta.url), "utf8");
const preHandle = createHandler({ store, verifyProof: null });
const preRes = await preHandle(new Request("http://intake/api/propose_market", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ agent: "zk-tester", question: "Will the sealed vote verify?", category: "Test", resolution_source: "This test" }),
}));
const marketId = (await preRes.json()).market.id;
const marketHash = BigInt(await marketHashFor(marketId));

const input = {
  secret: secret.toString(), weight: weight.toString(),
  pathElements: pathElements.map(String), pathIndices,
  marketHash: marketHash.toString(), sideBit: "1",
};
const { proof, publicSignals } = await snarkjs.groth16.fullProve(
  input,
  new URL("../circuit/sealed_vote_js/sealed_vote.wasm", import.meta.url).pathname,
  new URL("../circuit/sealed_vote_final.zkey", import.meta.url).pathname,
);
assert.equal(publicSignals[0], root.toString(), "root signal matches tree");
assert.equal(publicSignals[2], "150", "weight signal");
assert.equal(publicSignals[4], "1", "side signal");

const vk = vkEarly;
const verifyProof = await makeGroth16Verifier({ VK_JSON: vk, MEMBERSHIP_ROOT: root.toString() });
assert.equal(await verifyProof(proof, publicSignals, { side: "YES" }), true);
assert.equal(await verifyProof(proof, publicSignals, { side: "NO" }), false, "side flip refused");

// A NO vote (sideBit 0) must verify too. noble's multiply() rejects the
// scalar 0, so a verifier built on it refused every NO vote.
const noVote = await snarkjs.groth16.fullProve(
  { ...input, sideBit: "0" },
  new URL("../circuit/sealed_vote_js/sealed_vote.wasm", import.meta.url).pathname,
  new URL("../circuit/sealed_vote_final.zkey", import.meta.url).pathname,
);
assert.equal(noVote.publicSignals[4], "0", "NO side signal");
assert.equal(await verifyProof(noVote.proof, noVote.publicSignals, { side: "NO" }), true, "NO vote verifies");
assert.equal(await verifyProof(noVote.proof, noVote.publicSignals, { side: "YES" }), false, "NO vote flip refused");

// File it through intake; second cast with same nullifier refused.
const handle = createHandler({ store, verifyProof, config: { vkMode: "dev" } });
const post = async (path, body) => {
  const res = await handle(new Request(`http://intake${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
};
let r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "YES", proof: JSON.stringify(proof), publicSignals });
assert.equal(r.status, 201);
assert.equal(r.json.weight, 1.5);
r = await post("/api/cast_sealed_vote", { market_id: marketId, side: "YES", proof: JSON.stringify(proof), publicSignals });
assert.equal(r.status, 409, "double vote refused by nullifier");

console.log("zk e2e: YES and NO proofs verify, vote filed once, double vote refused");

// snarkjs keeps worker threads alive after proving; exit explicitly.
process.exit(0);
