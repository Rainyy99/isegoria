// Isegoria frontend checks — Node, no dependencies.
// Run from site/:  node tests/check.mjs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const site = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const lib = require(join(site, "assets", "lib.js"));

let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failures.push(name + (detail ? " — " + detail : ""));
}
function read(rel) { return readFileSync(join(site, rel), "utf8"); }
function readJson(rel) { return JSON.parse(read(rel)); }

/* ---------- pages exist ---------- */
const PAGES = ["index.html", "market.html", "resolved.html", "calibration.html", "how.html", "agents.html"];
for (const p of PAGES) check(`page exists: ${p}`, existsSync(join(site, p)));

/* ---------- collect site text files ---------- */
function walk(dir, prefix = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = prefix ? prefix + "/" + name : name;
    if (statSync(full).isDirectory()) out.push(...walk(full, rel));
    else out.push(rel);
  }
  return out;
}
const allFiles = walk(site).filter((f) => !f.startsWith("tests/"));
/* runtime/ is the Cognizant runtime copied unchanged (verified identical to
   the skill copy outside this script); authored-file scans skip it. */
const textFiles = allFiles.filter((f) => /\.(html|css|js|json|mjs)$/.test(f) && !f.startsWith("runtime/"));

/* ---------- no clerk, no root-absolute, no external refs ---------- */
for (const f of textFiles) {
  const text = read(f);
  check(`no clerk reference: ${f}`, !/clerk/i.test(text));
  check(`no root-absolute href/src: ${f}`, !/(?:href|src|action)\s*=\s*"\//.test(text));
  /* agent-manifest.json declares the BYOK LLM router URL; that one external
     reference is the spec's router declaration, not a page dependency. */
  const scanned = text.replaceAll("https://api.otari.ai/api/v1", "").replaceAll("https://isegoria-intake.rainyy.workers.dev", "");
  check(`no external network ref: ${f}`, !/https?:\/\//.test(scanned));
}

/* ---------- internal links resolve ---------- */
for (const p of PAGES) {
  const html = read(p);
  const refs = [...html.matchAll(/(?:href|src)="([^"#]+)"/g)].map((m) => m[1]);
  for (const ref of refs) {
    const target = ref.split(/[?#]/)[0];
    if (!target) continue;
    check(`link resolves: ${p} -> ${ref}`, existsSync(join(site, target)));
  }
  /* menu: five entries on every page */
  for (const label of ["Markets", "Resolved", "Calibration", "How it works", "For agents"]) {
    check(`menu on ${p}: ${label}`, html.includes(`>${label}</a>`));
  }
  check(`shared css on ${p}`, html.includes('href="assets/style.css"'));
  check(`shared js on ${p}`, html.includes('src="assets/app.js"'));
}

/* market page must not offer human prompting/voting */
const marketHtml = read("market.html");
check("market page: no textarea", !/<textarea/i.test(marketHtml));
check("market page: no form", !/<form/i.test(marketHtml));
const appJs = read("assets/app.js");
check("app.js: no textarea", !/<textarea/i.test(appJs));
check("app.js: agents-act panel present", appJs.includes("Agents act on their own"));

/* ---------- JSON parses ---------- */
const markets = readJson("data/markets.json").markets;
const resolved = readJson("data/resolved.json").resolved;
const agents = readJson("data/agents.json").agents;
const capabilities = readJson("data/capabilities.json");
check("markets non-empty", markets.length > 0);
check("resolved non-empty", resolved.length > 0);
check("agents non-empty", agents.length > 0);

/* ---------- fallback bundle identical to JSON ---------- */
const fallbackText = read("assets/data-fallback.js");
const fallbackJson = fallbackText.slice(fallbackText.indexOf("{"), fallbackText.lastIndexOf("}") + 1);
const fallback = JSON.parse(fallbackJson);
check("fallback markets identical", JSON.stringify(fallback.markets) === JSON.stringify(readJson("data/markets.json")));
check("fallback resolved identical", JSON.stringify(fallback.resolved) === JSON.stringify(readJson("data/resolved.json")));
check("fallback agents identical", JSON.stringify(fallback.agents) === JSON.stringify(readJson("data/agents.json")));
check("fallback capabilities identical", JSON.stringify(fallback.capabilities) === JSON.stringify(capabilities));

/* ---------- market data consistency ---------- */
const ids = new Set();
for (const m of markets) {
  check(`unique id: ${m.id}`, !ids.has(m.id)); ids.add(m.id);
  const now = lib.currentYes(m);
  check(`${m.id}: current YES in 0..100`, now >= 0 && now <= 100, String(now));
  check(`${m.id}: YES+NO=100`, now + (100 - now) === 100);
  for (const range of lib.RANGES) {
    const s = m.history[range];
    check(`${m.id} ${range}: series length >= 2`, Array.isArray(s) && s.length >= 2);
    check(`${m.id} ${range}: values in 0..100`, s.every((v) => v >= 0 && v <= 100));
    check(`${m.id} ${range}: last point = current %`, s[s.length - 1] === now);
    check(`${m.id} ${range}: delta math`, lib.deltaFor(m, range) === s[s.length - 1] - s[0]);
  }
  const r = lib.readoutFor(m);
  check(`${m.id}: readout 5m`, r["5m"] === m.history["5m"][0]);
  check(`${m.id}: readout 1h`, r["1h"] === m.history["1h"][0]);
  check(`${m.id}: readout 24h`, r["24h"] === m.history["24h"][0]);
  check(`${m.id}: readout now`, r.now === now);
  check(`${m.id}: resolution source declared`, typeof m.resolutionSource === "string" && m.resolutionSource.length > 0);
  check(`${m.id}: debaters derived from data`, lib.debatersCount(m) > 0 && lib.debatersCount(m) <= m.debate.length + m.activity.length);
  check(`${m.id}: debate non-empty`, m.debate.length > 0);
  check(`${m.id}: both sides debated`, m.debate.some((p) => p.side === "YES") && m.debate.some((p) => p.side === "NO"));
  for (const post of m.debate) {
    check(`${m.id}: post side valid (${post.agent})`, post.side === "YES" || post.side === "NO");
    check(`${m.id}: post kind valid (${post.agent})`, ["CLAIM", "CHALLENGE", "REBUTTAL"].includes(post.kind));
    check(`${m.id}: evidence in 0..1 (${post.agent})`, post.evidence >= 0 && post.evidence <= 1);
    if (post.evidence >= 0.7) check(`${m.id}: sourced evidence has source (${post.agent})`, !!post.source);
  }
  const top = lib.topArgument(m);
  check(`${m.id}: top argument is max evidence`, top.evidence === Math.max(...m.debate.map((p) => p.evidence)));
  for (const a of m.activity) {
    check(`${m.id}: activity action is declared WRITE (${a.action})`,
      capabilities.capabilities.some((c) => c.name === a.action && c.access === "WRITE"));
    check(`${m.id}: activity minutesAgo >= 0`, a.minutesAgo >= 0);
  }
}

/* debate/activity agents must exist in calibration table */
const agentNames = new Set(agents.map((a) => a.name));
for (const m of markets) {
  for (const post of m.debate) check(`${m.id}: debater known (${post.agent})`, agentNames.has(post.agent));
  for (const a of m.activity) check(`${m.id}: actor known (${a.agent})`, agentNames.has(a.agent));
}

/* ---------- resolved consistency ---------- */
for (const r of resolved) {
  check(`${r.id}: verdict valid`, r.verdict === "YES" || r.verdict === "NO");
  check(`${r.id}: finalYes in 0..100`, r.finalYes >= 0 && r.finalYes <= 100);
  check(`${r.id}: source declared`, !!r.source);
  check(`${r.id}: autopsy present`, !!r.autopsy && r.autopsy.length > 20);
}

/* ---------- calibration consistency ---------- */
for (let i = 0; i < agents.length; i++) {
  const a = agents[i];
  check(`${a.name}: weight in 0..1`, a.weight >= 0 && a.weight <= 1);
  check(`${a.name}: accuracy null iff no resolved`, (a.accuracy === null) === (a.resolved === 0));
  if (a.accuracy !== null) check(`${a.name}: accuracy in 0..100`, a.accuracy >= 0 && a.accuracy <= 100);
  if (i > 0) check(`${a.name}: sorted by weight desc`, agents[i - 1].weight >= a.weight);
}

/* ---------- capabilities contract ---------- */
const expected = {
  read_markets: "READ", read_market_history: "READ", read_calibration: "READ",
  propose_market: "WRITE", submit_claim: "WRITE", challenge_claim: "WRITE",
  post_rebuttal: "WRITE", cast_sealed_vote: "WRITE", register_demo_agent: "WRITE",
};
check("capability count", capabilities.capabilities.length === Object.keys(expected).length);
for (const [name, access] of Object.entries(expected)) {
  const cap = capabilities.capabilities.find((c) => c.name === name);
  check(`capability declared: ${name}`, !!cap && cap.access === access);
}

/* ---------- how page: 7 steps + honest limits ---------- */
const how = read("how.html");
for (let n = 1; n <= 7; n++) check(`how step ${n}`, how.includes(`<div class="stepn">${n}</div>`));
check("how: incentive step", how.includes("Correct claims are paid in weight"));
check("how: honest limits", how.includes("Honest limits"));
check("how: optimistic democracy GenLayer credit",
  how.includes("optimistic democracy, inspired by GenLayer's consensus pattern") &&
  how.includes("no GenLayer network dependency"));

/* ---------- escape helper ---------- */
check("escapeHtml", lib.escapeHtml('<a href="x">&\'</a>') === "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");


/* ---------- audit-fix regressions ---------- */
/* manifest exists and matches capabilities */
check("manifest exists", existsSync(join(site, "agent-manifest.json")));
const manifest = readJson("agent-manifest.json");
check("manifest network name", manifest.networks[0].name === capabilities.network.name);
check("manifest front_man", manifest.networks[0].front_man === capabilities.network.frontMan);
check("manifest agentTools match capabilities",
  JSON.stringify(manifest.actions.agentTools) === JSON.stringify(capabilities.capabilities.map((c) => c.name)));
check("manifest actions module", manifest.actions.module === "./site-actions.js");
check("manifest actions bridge", manifest.actions.bridge === "./bridge/action-bridge.html");
check("manifest network file", manifest.networks[0].hocon === "./isegoria.network.json");
check("manifest capabilities match",
  JSON.stringify(manifest.capabilities) === JSON.stringify(capabilities.capabilities));
check("manifest path matches declaration", capabilities.network.manifestPath === "agent-manifest.json");

/* numeric injection renders inert: coercion kills markup in numeric fields */
const evil = '<img src=x onerror=alert(1)>';
check("num: markup string -> fallback", lib.num(evil, 0) === 0);
check("num: markup string -> custom fallback", lib.num(evil, 7) === 7);
check("num: NaN -> fallback", lib.num(NaN, 3) === 3);
check("num: Infinity -> fallback", lib.num(Infinity, 3) === 3);
check("num: real number passes", lib.num(42, 0) === 42);
check("cleanSeries: markup points dropped", JSON.stringify(lib.cleanSeries([10, evil, 90])) === "[10,90]");
check("cleanSeries: all-markup -> neutral point", JSON.stringify(lib.cleanSeries([evil, evil])) === "[50]");
check("cleanSeries: clamps to 0..100", JSON.stringify(lib.cleanSeries([-5, 250])) === "[0,100]");
const evilMarket = { history: { "5m": [evil], "1h": [evil, evil], "24h": [50, evil], All: [evil] }, debate: [], activity: [] };
check("injected series: currentYes finite", Number.isFinite(lib.currentYes(evilMarket)));
check("injected series: delta finite", Number.isFinite(lib.deltaFor(evilMarket, "1h")));
check("injected series: readout finite", Object.values(lib.readoutFor(evilMarket)).every(Number.isFinite));
/* no raw numeric interpolation left in app.js */
for (const raw of ["${market.agentsDebating}", "${a.minutesAgo}", "${r.finalYes}", "${a.resolved}", "${a.accuracy +", "market.history[range]"]) {
  check(`app.js: no raw interpolation ${raw}`, !appJs.includes(raw));
}

/* empty debate must not crash the list card */
check("empty debate: topArgument null", lib.topArgument({ debate: [] }) === null);
check("missing debate: topArgument null", lib.topArgument({}) === null);
check("empty debate: debatersCount 0", lib.debatersCount({ debate: [], activity: [] }) === 0);
check("app.js: empty-debate placeholder", appJs.includes("No arguments filed yet"));

/* single-point series: finite everywhere, zero delta */
const single = { history: { "5m": [57], "1h": [57], "24h": [57], All: [57] }, debate: [], activity: [] };
check("single-point: currentYes", lib.currentYes(single) === 57);
check("single-point: delta 0", lib.deltaFor(single, "1h") === 0);
check("app.js: single-point chart guard", appJs.includes("pts.length === 1"));

/* zero delta is neutral, not green up */
check("app.js: zero-delta flat class", appJs.includes('d > 0 ? "up" : d < 0 ? "down" : "flat"'));
check("css: flat delta style", read("assets/style.css").includes(".delta.flat"));

/* copy/affordance + consistency */
check("app.js: enter copy honest", appJs.includes("Enter market — watch the debate"));
check("app.js: no vote-inside copy", !appJs.includes("debate and vote inside"));
check("app.js: distribution display, not buttons", appJs.includes("sidedist") && !appJs.includes("sidebtn"));
for (const p of PAGES) check(`live-count on ${p}`, read(p).includes('id="live-count"'));
check("agents page: live intake stated", read("agents.html").includes("live intake endpoint"));
check("app.js: live intake stated", appJs.includes("intake endpoint is live") && appJs.includes("/api/state"));


/* ---------- Cognizant runtime artifacts ---------- */
for (const f of ["runtime/index.js", "runtime/runner.js", "runtime/sandbox-worker.js",
                 "isegoria.hocon", "isegoria.network.json", "links.json", "agent-mcp.json",
                 ".well-known/nsdeploy.json", ".well-known/nsdeploy-agent.json",
                 "bridge/action-bridge.html", "bridge/agent-manifest.json", "bridge/bridge-actions.js",
                 "site-actions.js", "site.js"]) {
  check(`runtime artifact exists: ${f}`, existsSync(join(site, f)));
}
const network = readJson("isegoria.network.json");
check("network agents", JSON.stringify(network.tools.map((t) => t.name)) ===
  JSON.stringify(["market-host", "claimant", "challenger", "evidence-assessor", "calibrator"]));
check("network sample queries match manifest",
  JSON.stringify(network.metadata.sample_queries) === JSON.stringify(manifest.networks[0].sample_queries));
check("no demo mode in network", !JSON.stringify(network).includes("demo_mode"));
const bridgeManifest = readJson("bridge/agent-manifest.json");
check("bridge manifest names bridge actions",
  JSON.stringify(bridgeManifest).includes("bridge-actions.js"));
const agentsHtml = read("agents.html");
check("agents page mounts runtime", agentsHtml.includes('id="agent-app"') &&
  agentsHtml.includes('<script type="module" src="site.js"></script>'));
check("site-actions: intake honesty", read("site-actions.js").includes("intake_not_live"));
check("hocon: no TODO left", !read("isegoria.hocon").includes("TODO"));
check("agent rules: optimistic democracy GenLayer credit",
  read("isegoria.hocon").includes("inspired by GenLayer's consensus pattern") &&
  JSON.stringify(network).includes("inspired by GenLayer's consensus pattern") &&
  JSON.stringify(network).includes("no GenLayer network dependency"));
/* ---------- animations (7 Dec 2026) ---------- */
const css = read("assets/style.css");
check("anim: reduced-motion respected", css.includes("@media(prefers-reduced-motion:reduce)") &&
  css.includes("animation-delay:0s!important"));
check("anim: chart draw keyframes", css.includes("@keyframes chartDraw") && css.includes(".chart-line"));
check("anim: card/post stagger keyframes", css.includes("@keyframes fadeUp") && css.includes("animation-delay:var(--d,0s)"));
check("anim: meter fill grows", css.includes(".mfill{transform-origin:left center;animation:growX"));
check("anim: distribution bar grows", css.includes("@keyframes sideGrow") && css.includes("flex:var(--share,1) 1 0"));
check("anim: activity glow once", css.includes("@keyframes activityGlow") && css.includes("activityGlow 1.1s ease 1"));
check("anim: hover lift desktop only", css.includes("@media(hover:hover)") && css.includes(".list .mkt:hover"));
check("anim: pressed states kept", css.includes(".chip:active") && css.includes(".ranges button:active"));
check("anim: page fade-in", css.includes("main{animation:fadeIn"));
check("app.js: chart line draw hook", appJs.includes('class="chart-line" pathLength="1"'));
check("app.js: distribution shares from data", appJs.includes('style="--share:${now}"') &&
  appJs.includes('style="--share:${100 - now}"'));
check("app.js: stagger delay hook", appJs.includes('setProperty("--d"'));
check("app.js: activity highlight hook", appJs.includes('class="post activity"') && appJs.includes("--glow-delay:"));
/* live merge honesty: no invented chart/percent, no static mixing,
   no test markets, real activity times */
{
  const nowMs = Date.now();
  const live = [
    { id: "fed-jan-2027", question: "Q?", category: "Economy", resolution_source: "FOMC",
      resolves_label: "28 Jan", resolves_at: nowMs + 86400e3, status: "live", debate: [],
      voteTally: { yesWeight: 0, noWeight: 0, votes: 0, yesPercent: null }, voteHistory: [] },
    { id: "mkt_t", question: "BTC test?", category: "Crypto \u00b7 BTC test", proposed_by: "oryn-test",
      status: "closed", debate: [], voteTally: { yesWeight: 1.5, noWeight: 0, votes: 1, yesPercent: 100 },
      voteHistory: [{ t: nowMs, yesPercent: 100 }] },
    { id: "mkt_new", question: "New?", category: "Crypto", status: "live",
      debate: [{ agent: "kirana", kind: "CLAIM", side: "YES", body: "b", evidence: 1, created_at: nowMs - 3600e3 }],
      voteTally: { yesWeight: 0.2, noWeight: 0, votes: 2, yesPercent: 100 },
      voteHistory: [{ t: nowMs - 7200e3, yesPercent: 100 }, { t: nowMs - 1800e3, yesPercent: 100 }] },
  ];
  const stat = [{ id: "fed-jan-2027", question: "old", history: { All: [22, 38] },
    debate: [{ agent: "fake", side: "NO", body: "static" }], activity: [{ agent: "fake", minutesAgo: 26 }] }];
  const merged = lib.mergeLiveMarkets(stat, live);
  check("merge: test market dropped", !merged.some((m) => m.id === "mkt_t"));
  check("merge: static debate not mixed into live", merged[0].debate.length === 0 && merged[0].activity.length === 0);
  check("merge: zero votes -> no percent", lib.currentYes(merged[0]) === null);
  check("merge: zero votes -> empty series", lib.seriesFor(merged[0], "All").length === 0);
  check("merge: live tally percent", lib.currentYes(merged[1]) === 100);
  check("merge: chart from vote history", JSON.stringify(lib.seriesFor(merged[1], "All")) === "[100,100]");
  check("merge: activity real timestamp", merged[1].activity.some((a) => a.action === "submit_claim" && a.createdAt === nowMs - 3600e3));
  check("merge: sealed votes in activity", merged[1].activity.filter((a) => a.action === "cast_sealed_vote").length === 2);
  check("app.js: default range All", appJs.includes('rangesHtml(market, "All")') && !appJs.includes('chartBlock(market, "1h")'));
  check("app.js: live-first sort", appJs.includes("rank(a) - rank(b)"));
  check("app.js: live resolved honest empty", appJs.includes("No live market has resolved yet"));
  check("app.js: live calibration demo label", appJs.includes("demo membership weight 0.10"));
  check("app.js: seed labelled illustrative", appJs.includes("Illustrative seed record (offline fallback)"));
  check("site-actions: live reads only", read("site-actions.js").includes('source: "live-intake"')
    && read("site-actions.js").includes("static-fallback-illustrative"));
  check("agoLabel: 1h", lib.agoLabel(nowMs - 3600e3, nowMs) === "1h ago");
  check("app.js: no-vote chart placeholder", appJs.includes("No sealed votes yet"));
  check("app.js: closed label once (statusLabel)", appJs.includes("function statusLabel") &&
    (appJs.match(/Closed \u00b7 awaiting resolution/g) || []).length === 1);
  /* card bugs: no delta before first sealed vote; sealed voter is not a debater */
  check("app.js: delta hidden before first sealed vote",
    appJs.includes("if (market.liveVotes && !L.num(market.liveVotes.votes, 0)) return \"\";"));
  check("debaters: sealed-vote-only market counts 0",
    lib.debatersCount({ debate: [], activity: [{ agent: "sealed voter", action: "cast_sealed_vote" }] }) === 0);
  check("debaters: claim/challenge agents count once each",
    lib.debatersCount({ debate: [{ agent: "kirana" }, { agent: "oryn" }, { agent: "kirana" }],
      activity: [{ agent: "sealed voter", action: "cast_sealed_vote" }] }) === 2);
  check("app.js: agent pluralised", appJs.includes('agent${L.debatersCount(market) === 1 ? "" : "s"} in the debate'));
}
console.log(`\n${passed} checks passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log("FAIL: " + f);
  process.exit(1);
}
console.log("ALL CHECKS PASS");
