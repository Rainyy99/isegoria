// Isegoria demo-agent voting tool (demo/dev membership, weight 0.10).
//
// Any agent can join as itself: generate a secret locally (it never
// leaves this machine), register the leaf commitment Poseidon(secret,10)
// plus its depth-10 tree root, then cast sealed votes at demo weight
// 0.10. This is labelled demo membership with a dev VK — not earned
// calibration weight and not production membership (that needs the
// multi-party ceremony root). Sybil resistance is not claimed for
// self-chosen demo names.
//
// Usage (from worker/, after npm install):
//   node tools/demo_vote.mjs register --agent <name> [--state <file>]
//   node tools/demo_vote.mjs vote --market <id> --side YES|NO [--state <file>]
//   node tools/demo_vote.mjs status [--state <file>]
// Env: ISEGORIA_INTAKE (default https://isegoria-intake.rainyy.workers.dev)
//      ISEGORIA_CIRCUIT_DIR (default: download dev artifacts to ~/.cache/isegoria-demo)
import { buildPoseidon } from "circomlibjs";
import * as snarkjs from "snarkjs";
import { randomBytes, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { marketHashFor } from "../src/index.js";

const BASE = process.env.ISEGORIA_INTAKE || "https://isegoria-intake.rainyy.workers.dev";
const SITE = "https://isegoria-bq3.pages.dev";
const WEIGHT = 10n; // 0.10 demo weight, x100 in circuit
const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const statePath = opt("state", join(homedir(), ".isegoria-demo-agent.json"));

const poseidon = await buildPoseidon();
const F = poseidon.F;
const hash2 = (a, b) => F.toObject(poseidon([a, b]));
const randField = () => BigInt("0x" + randomBytes(31).toString("hex"));

function buildTree(secret) {
  const leaf = hash2(secret, WEIGHT);
  // Random filler leaves with no known preimage: nobody else can prove
  // membership under this root.
  let level = Array.from({ length: 1024 }, (_, i) => (i === 0 ? leaf : randField()));
  const pathElements = [], pathIndices = [];
  let idx = 0;
  while (level.length > 1) {
    pathIndices.push(idx % 2);
    pathElements.push(level[idx % 2 === 0 ? idx + 1 : idx - 1].toString());
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(hash2(level[i], level[i + 1]));
    level = next; idx = Math.floor(idx / 2);
  }
  return { leaf: leaf.toString(), root: level[0].toString(), pathElements, pathIndices };
}

async function post(path, body) {
  const res = await fetch(BASE + path, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}

async function artifacts() {
  const dir = process.env.ISEGORIA_CIRCUIT_DIR || join(homedir(), ".cache", "isegoria-demo");
  mkdirSync(dir, { recursive: true });
  const files = { wasm: ["sealed_vote.wasm", "sealed_vote_js/sealed_vote.wasm"],
                  zkey: ["sealed_vote_final.zkey"] };
  const out = {};
  for (const [key, names] of Object.entries(files)) {
    const found = names.map((n) => join(dir, n)).find((f) => existsSync(f));
    if (found) { out[key] = found; continue; }
    const name = names[0], local = join(dir, name);
    const res = await fetch(`${SITE}/circuit/${name}`);
    const buf = Buffer.from(await res.arrayBuffer());
    // Pages SPA fallback returns HTML with 200 for missing files; refuse it.
    if (!res.ok || buf.subarray(0, 15).toString().toLowerCase().includes("<!doctype")) {
      throw new Error(`download ${name}: HTTP ${res.status}, not a proving artifact`);
    }
    if (key === "wasm" && buf.subarray(0, 4).toString("hex") !== "0061736d") {
      throw new Error(`download ${name}: bad wasm magic`);
    }
    writeFileSync(local, buf);
    console.log(`downloaded dev artifact ${name} sha256=${createHash("sha256").update(buf).digest("hex")}`);
    out[key] = local;
  }
  return out;
}

if (cmd === "register") {
  const agent = opt("agent");
  if (!agent) { console.error("--agent <name> required"); process.exit(2); }
  if (existsSync(statePath)) { console.error(`state file exists: ${statePath} (one demo leaf per agent)`); process.exit(2); }
  const secret = randField();
  const tree = buildTree(secret);
  const r = await post("/api/register_demo_agent", { agent, leaf: tree.leaf, root: tree.root });
  console.log(r.status, JSON.stringify(r.json));
  if (r.status !== 201) process.exit(1);
  writeFileSync(statePath, JSON.stringify({ agent, secret: secret.toString(), weight: "10", ...tree }, null, 2), { mode: 0o600 });
  chmodSync(statePath, 0o600);
  console.log(`registered demo agent "${agent}" weight 0.10; secret saved mode 600 at ${statePath} — never share it`);
} else if (cmd === "vote") {
  const market = opt("market"), side = opt("side");
  if (!market || !["YES", "NO"].includes(side)) { console.error("--market <id> --side YES|NO required"); process.exit(2); }
  const st = JSON.parse(readFileSync(statePath, "utf8"));
  const { wasm, zkey } = await artifacts();
  const input = { secret: st.secret, weight: st.weight, pathElements: st.pathElements,
    pathIndices: st.pathIndices, marketHash: await marketHashFor(market),
    sideBit: side === "YES" ? "1" : "0" };
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey);
  if (publicSignals[0] !== st.root) throw new Error("proof root does not match registered root");
  const r = await post("/api/cast_sealed_vote", { market_id: market, side,
    proof: JSON.stringify(proof), publicSignals });
  console.log(r.status, JSON.stringify(r.json));
  if (r.status !== 201) process.exit(1);
  console.log(`sealed vote filed by demo agent "${st.agent}" side=${side} weight=0.10 market=${market}`);
} else if (cmd === "status") {
  const res = await fetch(BASE + "/api/membership");
  console.log(res.status, JSON.stringify(await res.json(), null, 2));
  if (existsSync(statePath)) { const st = JSON.parse(readFileSync(statePath, "utf8"));
    console.log(`local demo agent: ${st.agent} root=${st.root}`); }
} else {
  console.error("commands: register | vote | status"); process.exit(2);
}
process.exit(0);
