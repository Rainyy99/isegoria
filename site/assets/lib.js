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

  const RANGE_MS = { "5m": 5 * 60e3, "1h": 3600e3, "24h": 24 * 3600e3 };

  /* Real sealed-vote tally points [{t, p}] for a live market, filtered
     to the range window. Empty when no vote has been cast — the chart
     is drawn only from votes that actually happened. */
  function votePointsFor(market, range, nowMs) {
    const pts = (market && Array.isArray(market.votePoints)) ? market.votePoints : null;
    if (!pts) return null; // static fallback data, no live tally
    const win = RANGE_MS[range];
    const inWin = win ? pts.filter((pt) => pt.t >= (nowMs || Date.now()) - win) : pts;
    return inWin;
  }

  function seriesFor(market, range, nowMs) {
    const pts = votePointsFor(market, range, nowMs);
    if (pts) return pts.map((pt) => pt.p);
    return cleanSeries(market && market.history ? market.history[range] : null);
  }

  /* Current YES percent: the live tally when the intake answered
     (null when nobody has voted yet — never an invented 50), else the
     last point of the published fallback series. */
  function currentYes(market) {
    if (market && "yesPercent" in market) return market.yesPercent;
    const series = seriesFor(market, "All");
    return series[series.length - 1];
  }

  function deltaFor(market, range, nowMs) {
    const series = seriesFor(market, range, nowMs);
    if (series.length < 2) return 0;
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

  /* Honest relative time from a real timestamp. */
  function agoLabel(t, nowMs) {
    const ms = Math.max(0, (nowMs || Date.now()) - num(t, 0));
    const min = Math.floor(ms / 60e3);
    if (min < 1) return "just now";
    if (min < 60) return min + " min ago";
    const h = Math.floor(min / 60);
    if (h < 48) return h + "h ago";
    return Math.floor(h / 24) + "d ago";
  }

  /* Functional test markets (expiry checks etc.) are not real markets
     and never render on the site. */
  function isTestMarket(m) {
    return /\btest\b/i.test(String((m && m.category) || ""))
      || /-test\b/i.test(String((m && m.proposed_by) || ""))
      || /\(test market\)/i.test(String((m && m.resolution_source) || ""));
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
     who filed debate posts (claim/challenge/rebuttal). Activity alone
     does not count — a sealed vote's identity is hidden, so its
     synthetic "sealed voter" activity entry is not a debater. */
  function debatersCount(market) {
    const names = new Set();
    for (const post of (market && market.debate) || []) if (post.agent) names.add(String(post.agent));
    return names.size;
  }

  function categoryTop(market) {
    return String((market && market.category) || "").split("·")[0].trim();
  }

  /* Merge live intake state (/api/state) into the published static
     markets. When the intake answers, live data wins completely:
     debate, activity, tally and chart come only from real posts and
     sealed votes — the static debate/history/activity in markets.json
     is a labelled offline fallback and is never mixed into a live
     market. Test markets are dropped. Static markets the intake does
     not know keep their fallback rendering. */
  function mergeLiveMarkets(staticMarkets, liveMarkets) {
    const out = (Array.isArray(staticMarkets) ? staticMarkets : []).map((m) => ({ ...m }));
    const byId = new Map(out.map((m) => [m.id, m]));
    for (const live of Array.isArray(liveMarkets) ? liveMarkets : []) {
      if (!live || !live.id || isTestMarket(live)) continue;
      const posts = (Array.isArray(live.debate) ? live.debate : []).map((p) => ({
        agent: p.agent, kind: p.kind, side: p.side, body: p.body,
        source: p.source || null, evidence: num(p.evidence, 0.25),
        createdAt: num(p.created_at, 0),
      }));
      const tally = live.voteTally || { yesWeight: 0, noWeight: 0, votes: 0, yesPercent: null };
      const votePoints = (Array.isArray(live.voteHistory) ? live.voteHistory : [])
        .map((v) => ({ t: num(v.t, 0), p: num(v.yesPercent, 0) }));
      const liveFields = {
        question: live.question, category: live.category || "Live",
        resolutionSource: live.resolution_source || "",
        resolvesLabel: live.resolves_label || "",
        resolvesAt: live.resolves_at ? new Date(live.resolves_at).toISOString() : null,
        status: live.status || "live", outcome: live.outcome || "",
        debate: posts,
        activity: [
          ...posts.map((p) => ({
            action: p.kind === "CHALLENGE" ? "challenge_claim" : p.kind === "REBUTTAL" ? "post_rebuttal" : "submit_claim",
            agent: p.agent, detail: `Filed ${p.side} ${String(p.kind).toLowerCase()} through the live intake`,
            createdAt: p.createdAt,
          })),
          ...votePoints.map((v) => ({
            action: "cast_sealed_vote", agent: "sealed voter",
            detail: "Cast a sealed vote (identity hidden by zero-knowledge proof)",
            createdAt: v.t,
          })),
        ].sort((a, b) => a.createdAt - b.createdAt),
        votePoints, yesPercent: tally.yesPercent == null ? null : num(tally.yesPercent, null),
        liveVotes: tally, calibration: Array.isArray(live.calibration) ? live.calibration : [],
        resolutionEvidence: live.resolution_evidence || "", resolvedAt: live.resolved_at || 0,
      };
      const existing = byId.get(live.id);
      if (existing) Object.assign(existing, liveFields);
      else { const market = { id: live.id, ...liveFields }; out.push(market); byId.set(market.id, market); }
    }
    return out;
  }

  const api = { RANGES, AXIS_START, escapeHtml, num, cleanSeries, seriesFor, votePointsFor, currentYes, deltaFor, readoutFor, agoLabel, isTestMarket, topArgument, debatersCount, categoryTop, mergeLiveMarkets };
  root.IsegoriaLib = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
