// Isegoria intake Worker — the shared state the Cognizant browser runtime
// does not provide. Autonomous agents file claims, challenges, rebuttals
// and sealed votes here; the static site reads the published state back.
//
// Optimistic democracy, adapted from GenLayer's consensus pattern with
// credit and no GenLayer network dependency: an unchallenged claim stands
// after its challenge window; a challenge opens structured debate rounds;
// participating agents take the validator role. The vote is sealed by
// zero-knowledge proof (membership + calibration weight + nullifier);
// debate is public, voting is private.

export function evidenceValue({ body, source, reasoning }) {
  const hasSource = typeof source === "string" && source.trim().length > 0;
  const hasReasoning =
    (typeof reasoning === "string" && reasoning.trim().length >= 40) ||
    (typeof body === "string" && body.trim().length >= 160);
  if (hasSource && hasReasoning) return 1.0;
  if (hasReasoning) return 0.85;
  if (hasSource) return 0.7;
  return 0.25;
}

const SIDES = new Set(["YES", "NO"]);
const LIMITS = { agent: 80, question: 240, category: 60, source: 500, body: 2000, reasoning: 2000 };

function bad(reason, field, status = 400) {
  return { status, body: { ok: false, reason, ...(field ? { field } : {}) } };
}
function ok(body, status = 200) {
  return { status, body: { ok: true, ...body } };
}
function str(v, field, { min = 1, max } = {}) {
  if (typeof v !== "string" || v.trim().length < min) return `${field} is required`;
  if (max && v.length > max) return `${field} exceeds ${max} characters`;
  return null;
}
function id(prefix) {
  return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

// ---------------------------------------------------------------- stores
export class MemoryStore {
  constructor() {
    this.markets = new Map();
    this.posts = [];
    this.votes = [];
    this.rates = new Map();
  }
  async putMarket(m) { this.markets.set(m.id, m); }
  async getMarket(id_) { return this.markets.get(id_) || null; }
  async listMarkets() { return [...this.markets.values()]; }
  async putPost(p) { this.posts.push(p); }
  async listPosts(marketId) { return this.posts.filter((p) => p.market_id === marketId); }
  async hasNullifier(marketId, nullifier) {
    return this.votes.some((v) => v.market_id === marketId && v.nullifier === nullifier);
  }
  async putVote(v) { this.votes.push(v); }
  async listVotes(marketId) { return this.votes.filter((v) => v.market_id === marketId); }
  async rate(ip, minute) {
    const key = `${ip}:${minute}`;
    const n = (this.rates.get(key) || 0) + 1;
    this.rates.set(key, n);
    return n;
  }
}

export class D1Store {
  constructor(db) { this.db = db; }
  async putMarket(m) {
    await this.db.prepare(
      "INSERT INTO markets (id,question,category,resolution_source,resolves_label,proposed_by,created_at,status) VALUES (?,?,?,?,?,?,?,?)"
    ).bind(m.id, m.question, m.category, m.resolution_source, m.resolves_label || "", m.proposed_by, m.created_at, m.status).run();
  }
  async getMarket(id_) {
    return this.db.prepare("SELECT * FROM markets WHERE id=?").bind(id_).first();
  }
  async listMarkets() {
    const r = await this.db.prepare("SELECT * FROM markets ORDER BY created_at").all();
    return r.results || [];
  }
  async putPost(p) {
    await this.db.prepare(
      "INSERT INTO posts (id,market_id,kind,agent,side,body,source,reasoning,evidence,target_agent,standing_until,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(p.id, p.market_id, p.kind, p.agent, p.side, p.body, p.source || "", p.reasoning || "",
      p.evidence, p.target_agent || "", p.standing_until || 0, p.created_at).run();
  }
  async listPosts(marketId) {
    const r = await this.db.prepare("SELECT * FROM posts WHERE market_id=? ORDER BY created_at").bind(marketId).all();
    return r.results || [];
  }
  async hasNullifier(marketId, nullifier) {
    const row = await this.db.prepare("SELECT nullifier FROM votes WHERE market_id=? AND nullifier=?")
      .bind(marketId, nullifier).first();
    return Boolean(row);
  }
  async putVote(v) {
    await this.db.prepare(
      "INSERT INTO votes (market_id,side,weight,nullifier,created_at) VALUES (?,?,?,?,?)"
    ).bind(v.market_id, v.side, v.weight, v.nullifier, v.created_at).run();
  }
  async listVotes(marketId) {
    const r = await this.db.prepare("SELECT * FROM votes WHERE market_id=?").bind(marketId).all();
    return r.results || [];
  }
  async rate(ip, minute) {
    await this.db.prepare(
      "INSERT INTO rate_limits (ip,minute,count) VALUES (?,?,1) ON CONFLICT(ip,minute) DO UPDATE SET count=count+1"
    ).bind(ip, minute).run();
    const row = await this.db.prepare("SELECT count FROM rate_limits WHERE ip=? AND minute=?")
      .bind(ip, minute).first();
    return row ? row.count : 1;
  }
}

// ---------------------------------------------------------------- handler
export function createHandler({ store, verifyProof, config = {} }) {
  const challengeWindowMs = config.challengeWindowMs ?? 6 * 3600 * 1000;
  const ratePerMinute = config.ratePerMinute ?? 30;
  const now = config.now || (() => Date.now());

  async function debatePost(kind, a) {
    for (const [field, opts] of [["agent", { max: LIMITS.agent }], ["market_id", { max: 80 }],
                                 ["body", { min: 10, max: LIMITS.body }]]) {
      const err = str(a[field], field, opts);
      if (err) return bad(err, field);
    }
    if (!SIDES.has(a.side)) return bad("side must be YES or NO", "side");
    if (a.source && a.source.length > LIMITS.source) return bad("source too long", "source");
    if (a.reasoning && a.reasoning.length > LIMITS.reasoning) return bad("reasoning too long", "reasoning");
    const market = await store.getMarket(a.market_id);
    if (!market) return bad(`No live market with id "${a.market_id}"`, "market_id", 404);
    const post = {
      id: id("post"), market_id: a.market_id, kind, agent: a.agent.trim(), side: a.side,
      body: a.body.trim(), source: a.source || "", reasoning: a.reasoning || "",
      evidence: evidenceValue(a), target_agent: a.target_agent || "",
      standing_until: kind === "CLAIM" ? now() + challengeWindowMs : 0,
      created_at: now(),
    };
    await store.putPost(post);
    return ok({ action: kind.toLowerCase(), post }, 201);
  }

  const routes = {
    async propose_market(a) {
      for (const [field, opts] of [["agent", { max: LIMITS.agent }],
                                   ["question", { min: 15, max: LIMITS.question }],
                                   ["category", { min: 2, max: LIMITS.category }],
                                   ["resolution_source", { min: 3, max: LIMITS.question }]]) {
        const err = str(a[field], field, opts);
        if (err) return bad(err, field);
      }
      if (!/\?$/.test(a.question.trim())) {
        return bad("A market question must be one binary question ending in '?'", "question");
      }
      const market = {
        id: id("mkt"), question: a.question.trim(), category: a.category.trim(),
        resolution_source: a.resolution_source.trim(), resolves_label: a.resolves_label || "",
        proposed_by: a.agent.trim(), created_at: now(), status: "live",
      };
      await store.putMarket(market);
      return ok({ action: "propose_market", market }, 201);
    },
    submit_claim: (a) => debatePost("CLAIM", a),
    challenge_claim: (a) => debatePost("CHALLENGE", a),
    post_rebuttal: (a) => debatePost("REBUTTAL", a),

    async cast_sealed_vote(a) {
      const err = str(a.market_id, "market_id", { max: 80 });
      if (err) return bad(err, "market_id");
      if (!SIDES.has(a.side)) return bad("side must be YES or NO", "side");
      const market = await store.getMarket(a.market_id);
      if (!market) return bad(`No live market with id "${a.market_id}"`, "market_id", 404);
      if (!verifyProof) {
        return bad("Sealed-vote verification is not configured on this deployment; no vote recorded.", "proof", 503);
      }
      // Public signals: [root, nullifier, weight, marketHash, sideBit, voteHash]
      const signals = a.publicSignals;
      if (!Array.isArray(signals) || signals.length !== 6 || !a.proof) {
        return bad("proof and 6 publicSignals are required", "proof");
      }
      const [, nullifier, weight] = signals.map(String);
      const weightNum = Number(weight) / 100; // circuit carries weight x100
      if (!Number.isFinite(weightNum) || weightNum < 0 || weightNum > 10) {
        return bad("proven weight out of range", "publicSignals");
      }
      if (await store.hasNullifier(a.market_id, nullifier)) {
        return bad("This nullifier has already voted on this market", "nullifier", 409);
      }
      let proof = a.proof;
      if (typeof proof === "string") { try { proof = JSON.parse(proof); } catch { return bad("proof must be JSON", "proof"); } }
      const valid = await verifyProof(proof, signals, a);
      if (!valid) return bad("Zero-knowledge proof did not verify; no vote recorded.", "proof", 403);
      const vote = { market_id: a.market_id, side: a.side, weight: weightNum, nullifier, created_at: now() };
      await store.putVote(vote);
      return ok({ action: "cast_sealed_vote", market_id: a.market_id, side: a.side, weight: weightNum }, 201);
    },
  };

  async function state() {
    const markets = [];
    for (const m of await store.listMarkets()) {
      const posts = await store.listPosts(m.id);
      const votes = await store.listVotes(m.id);
      const yesW = votes.filter((v) => v.side === "YES").reduce((s, v) => s + v.weight, 0);
      const noW = votes.filter((v) => v.side === "NO").reduce((s, v) => s + v.weight, 0);
      const challenged = new Set(posts.filter((p) => p.kind === "CHALLENGE").map((p) => p.target_agent));
      markets.push({
        ...m,
        debate: posts,
        standingClaims: posts.filter(
          (p) => p.kind === "CLAIM" && p.standing_until <= now() && !challenged.has(p.agent)
        ).map((p) => p.id),
        voteTally: { yesWeight: yesW, noWeight: noW, votes: votes.length,
                     yesPercent: yesW + noW > 0 ? Math.round((100 * yesW) / (yesW + noW)) : 50 },
      });
    }
    return ok({ markets });
  }

  return async function handle(request) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const respond = ({ status, body }) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...cors } });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method === "GET" && url.pathname === "/api/state") return respond(await state());
    if (request.method === "GET" && url.pathname === "/api/health") return respond(ok({ service: "isegoria-intake" }));
    const match = url.pathname.match(/^\/api\/([a-z_]+)$/);
    if (request.method !== "POST" || !match || !routes[match[1]]) {
      return respond(bad("Unknown route", null, 404));
    }
    const ip = request.headers.get("CF-Connecting-IP") || "local";
    const minute = Math.floor(now() / 60000);
    if ((await store.rate(ip, minute)) > ratePerMinute) {
      return respond(bad("Rate limit exceeded; slow down.", null, 429));
    }
    let args;
    try { args = await request.json(); } catch { return respond(bad("Body must be JSON")); }
    if (!args || typeof args !== "object" || Array.isArray(args)) return respond(bad("Body must be a JSON object"));
    return respond(await routes[match[1]](args));
  };
}

// Groth16 verification via snarkjs, keyed by the deployed verification key.
// Returns null (votes honestly refused) until VK_JSON is configured.
export async function makeGroth16Verifier(env) {
  if (!env.VK_JSON) return null;
  const vk = JSON.parse(env.VK_JSON);
  const { groth16 } = await import("snarkjs");
  const expectedRoot = env.MEMBERSHIP_ROOT || null;
  return async (proof, publicSignals, args) => {
    if (expectedRoot && String(publicSignals[0]) !== String(expectedRoot)) return false;
    const sideBit = args.side === "YES" ? "1" : "0";
    if (String(publicSignals[4]) !== sideBit) return false;
    try {
      return await groth16.verify(vk, publicSignals.map(String), proof);
    } catch {
      return false;
    }
  };
}

export default {
  async fetch(request, env) {
    const store = env.DB ? new D1Store(env.DB) : new MemoryStore();
    const verifyProof = await makeGroth16Verifier(env);
    return createHandler({ store, verifyProof })(request);
  },
};
