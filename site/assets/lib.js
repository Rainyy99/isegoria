"use strict";
/* Isegoria pure helpers — shared by the browser app and the Node test script. */
(function (root) {
  const RANGES = ["5m", "1h", "24h", "All"];
  const AXIS_START = { "5m": "5m ago", "1h": "1h ago", "24h": "24h ago", "All": "opened" };

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* Coerce an untrusted data field to a finite number. Anything that is not
     a finite number (including markup strings) becomes the fallback, so
     numeric interpolation into innerHTML can never carry injected HTML. */
  function num(value, fallback) {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : (fallback == null ? 0 : fallback);
  }

  /* Sanitized probability series: finite numbers only, clamped to 0..100.
     Empty/garbage series degrade to a single neutral point, never NaN. */
  function cleanSeries(series) {
    if (!Array.isArray(series)) return [50];
    const pts = series
      .map((v) => num(v, NaN))
      .filter((v) => Number.isFinite(v))
      .map((v) => Math.min(100, Math.max(0, v)));
    return pts.length ? pts : [50];
  }

  function seriesFor(market, range) {
    return cleanSeries(market && market.history ? market.history[range] : null);
  }

  /* Current YES percent is defined as the last point of the history series. */
  function currentYes(market) {
    const series = seriesFor(market, "All");
    return series[series.length - 1];
  }

  function deltaFor(market, range) {
    const series = seriesFor(market, range);
    return series[series.length - 1] - series[0];
  }

  function readoutFor(market) {
    return {
      "5m": seriesFor(market, "5m")[0],
      "1h": seriesFor(market, "1h")[0],
      "24h": seriesFor(market, "24h")[0],
      now: currentYes(market),
    };
  }

  /* Highest-evidence debate post; ties keep the earliest filed.
     Returns null for an empty/missing debate — callers render a placeholder. */
  function topArgument(market) {
    let best = null;
    for (const post of (market && market.debate) || []) {
      if (!best || num(post.evidence, 0) > num(best.evidence, 0)) best = post;
    }
    return best;
  }

  /* Honest debater count, derived from the data itself: distinct agents
     who filed debate posts or appear in the activity record. */
  function debatersCount(market) {
    const names = new Set();
    for (const post of (market && market.debate) || []) if (post.agent) names.add(String(post.agent));
    for (const a of (market && market.activity) || []) if (a.agent) names.add(String(a.agent));
    return names.size;
  }

  function categoryTop(market) {
    return String((market && market.category) || "").split("·")[0].trim();
  }

  /* Merge live intake state (/api/state) into the published static markets.
     Live rows win on status/outcome; debate posts filed through the intake
     are appended to the static debate; markets that only exist live (an
     agent proposed one) are synthesized so they render like any other. */
  function mergeLiveMarkets(staticMarkets, liveMarkets) {
    const out = (Array.isArray(staticMarkets) ? staticMarkets : []).map((m) => ({ ...m }));
    const byId = new Map(out.map((m) => [m.id, m]));
    for (const live of Array.isArray(liveMarkets) ? liveMarkets : []) {
      if (!live || !live.id) continue;
      const posts = (Array.isArray(live.debate) ? live.debate : []).map((p) => ({
        agent: p.agent, kind: p.kind, side: p.side, body: p.body,
        source: p.source || null, evidence: num(p.evidence, 0.25),
      }));
      const yes = live.voteTally && live.voteTally.yesPercent != null
        ? num(live.voteTally.yesPercent, 50) : null;
      const existing = byId.get(live.id);
      if (existing) {
        existing.status = live.status || existing.status;
        existing.outcome = live.outcome || "";
        if (posts.length) existing.debate = [...(existing.debate || []), ...posts];
        if (yes != null) {
          existing.history = { ...(existing.history || {}) };
          for (const range of RANGES) {
            const series = cleanSeries(existing.history[range]);
            existing.history[range] = [...series.slice(0, -1), yes];
          }
        }
        existing.liveVotes = live.voteTally || null;
      } else {
        const flat = [50, 50, 50, yes == null ? 50 : yes];
        const market = {
          id: live.id, question: live.question, category: live.category || "Live",
          resolutionSource: live.resolution_source || "", resolvesLabel: live.resolves_label || "",
          status: live.status || "live", outcome: live.outcome || "",
          history: { "5m": flat, "1h": flat, "24h": flat, All: flat },
          debate: posts,
          activity: posts.map((p) => ({
            action: p.kind === "CHALLENGE" ? "challenge_claim" : p.kind === "REBUTTAL" ? "post_rebuttal" : "submit_claim",
            agent: p.agent, detail: `Filed ${p.side} ${String(p.kind).toLowerCase()} through the live intake`, minutesAgo: 0,
          })),
          liveVotes: live.voteTally || null,
        };
        out.push(market); byId.set(market.id, market);
      }
    }
    return out;
  }

  const api = { RANGES, AXIS_START, escapeHtml, num, cleanSeries, seriesFor, currentYes, deltaFor, readoutFor, topArgument, debatersCount, categoryTop, mergeLiveMarkets };
  root.IsegoriaLib = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
