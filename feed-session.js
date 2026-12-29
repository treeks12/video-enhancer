/* Feed-aware media session coordinator.
 *
 * A social feed may reuse one <video> node for many sources or replace the
 * node while an old rVFC/inference promise is still in flight.  This tiny
 * coordinator gives every source a monotonic identity and retires the old
 * identity atomically.  Renderers can keep their expensive compiled model,
 * while frame pairs and async results remain owned by one session only.
 */
(function (root) {
  "use strict";

  function now() {
    return typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now() : Date.now();
  }

  function sourceKey(video) {
    if (!video) return "none";
    const source = String(video.currentSrc || video.src || "");
    const width = Number(video.videoWidth) || 0;
    const height = Number(video.videoHeight) || 0;
    // Duration changes frequently while MSE feeds append segments; it is not
    // part of source identity. loadedmetadata/emptied use force=true for a
    // same-URL replay or replacement.
    return `${source}|${width}x${height}`;
  }

  // Keep only timing and counters. No pixels, media URLs or persistent history.
  class PresentationStats {
    constructor() { this.events = []; this.start = 0; this.last = null; }
    trim(t) {
      while (this.start < this.events.length && this.events[this.start].t < t - 15000) this.start++;
      if (this.start > 1024) { this.events = this.events.slice(this.start); this.start = 0; }
    }
    add(kind, cost = null, t = now()) {
      this.trim(t);
      let gap = null;
      if (kind === "original" || kind === "interpolated") {
        if (this.last !== null && t > this.last) gap = t - this.last;
        this.last = t;
      }
      this.events.push({ t, kind, cost, gap });
    }
    report(t = now()) {
      this.trim(t);
      const counts = {received:0,original:0,interpolated:0,submitted:0,ready:0,expired:0,obsolete:0,refused:0};
      const gaps = [], costs = [];
      for (let i = this.start; i < this.events.length; i++) {
        const e = this.events[i];
        counts[e.kind]++;
        if (e.gap !== null) gaps.push(e.gap);
        if (Number.isFinite(e.cost)) costs.push(e.cost);
      }
      gaps.sort((a,b)=>a-b); costs.sort((a,b)=>a-b);
      const p = (values, q) => values[Math.ceil(values.length * q) - 1] ?? null;
      return {...counts, windowMs:15000, gapP95:p(gaps,.95), gapP99:p(gaps,.99),
        maxGap:p(gaps,1), inferenceP95:p(costs,.95)};
    }
  }

  class FeedSession {
    constructor(id, video, key) {
      this.id = id;
      this.stats = new PresentationStats();
      this.video = video;
      this.key = key;
      this.createdAt = now();
      this.retiredAt = 0;
      this.active = true;
      this.reason = "";
    }

    retire(reason = "source changed") {
      this.active = false;
      this.reason = reason;
      this.retiredAt = now();
      this.stats = null;
      this.video = null;
      this.key = "";
    }
  }

  class FeedSessionManager {
    constructor() {
      this.nextId = 0;
      this.active = null;
      this.retired = [];
    }

    ensure(video, { force = false, reason = "source changed" } = {}) {
      if (!video) return null;
      const key = sourceKey(video);
      if (!force && this.active && this.active.active &&
          this.active.video === video && this.active.key === key) {
        return this.active;
      }
      if (this.active?.active) {
        this.active.retire(reason);
        this.retired.push(this.active);
        if (this.retired.length > 8) this.retired.shift();
      }
      const session = new FeedSession(++this.nextId, video, key);
      this.active = session;
      return session;
    }

    isCurrent(session, video = session?.video) {
      return Boolean(session && session.active && this.active === session &&
        session.video === video);
    }

    retire(reason = "no active video") {
      if (this.active?.active) {
        this.active.retire(reason);
        this.retired.push(this.active);
        if (this.retired.length > 8) this.retired.shift();
      }
      this.active = null;
    }

    snapshot() {
      return this.active ? {
        id: this.active.id,
        width: this.active.video.videoWidth,
        height: this.active.video.videoHeight,
        active: this.active.active,
        ageMs: Math.max(0, now() - this.active.createdAt),
      } : null;
    }
  }

  root.VEFeedSessionManager = FeedSessionManager;
  root.VEFeedSourceKey = sourceKey;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { FeedSessionManager, sourceKey, PresentationStats };
  }
})(globalThis);
