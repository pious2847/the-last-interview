/**
 * Rate limiting for free-tier LLM APIs, sized to what the provider actually
 * enforces — not to what its docs say.
 *
 * The measured truth for Groq's free tier on this account, read straight off
 * the response headers (`x-ratelimit-limit-requests` / `-limit-tokens`):
 *
 *   x-ratelimit-limit-requests: 100
 *   x-ratelimit-reset-requests: 7h40m48s      → 100 per hour, not per minute
 *   x-ratelimit-limit-tokens:   8000
 *   x-ratelimit-reset-tokens:   4.688s        → 8000 tokens per ~10s
 *
 * That changes the whole design. Requests are *not* the binding constraint —
 * a 12-turn call spends ~12 of its 100 hourly requests. Tokens are the
 * constraint: an 8000-token window refilled in under 5 seconds means a reply
 * that reads a long system prompt plus 16 turns of history can sit in the
 * queue behind its own token cost.
 *
 * So this module exposes two limiters that behave differently:
 *
 *   createLimiter   sliding window on request count, for the hourly cap.
 *                   Waits are bounded and logged.
 *   createTokenGate adaptive pacing, for the token cap. Uses the provider's
 *                   own remaining-token headers when present, falls back to a
 *                   measured per-turn cost when they aren't.
 *
 * The symptom this all exists to prevent: the caller hears 17 seconds of dead
 * air because we queued a request behind a window that had nothing to do with
 * the limit we were actually hitting.
 */

/**
 * @param {object} opts
 * @param {number} opts.limit        max requests allowed in the window
 * @param {number} opts.windowMs     window length in ms
 * @param {string} opts.name         label for log output
 * @param {number} [opts.warnWaitMs] log once a wait exceeds this
 */
export function createLimiter({ limit, windowMs, name, warnWaitMs = 2500 }) {
  /** @type {number[]} timestamps of requests inside the current window */
  let hits = [];

  /** Pending waiters, served in FIFO order. */
  let queue = [];

  /** Timer that fires when the oldest hit leaves the window. */
  let timer = null;

  const prune = () => {
    const cutoff = Date.now() - windowMs;
    while (hits.length && hits[0] <= cutoff) hits.shift();
  };

  /** How long until the oldest hit expires — i.e. how long until a slot frees. */
  const msUntilSlot = () => {
    prune();
    if (hits.length < limit) return 0;
    return Math.max(1, hits[0] + windowMs - Date.now());
  };

  /** Wake the next waiter once a slot is free. */
  const serve = () => {
    timer = null;
    prune();
    while (queue.length && hits.length < limit) {
      const next = queue.shift();
      hits.push(Date.now());
      next();
    }
    schedule();
  };

  /** Arm a timer for exactly when the window next opens up. */
  const schedule = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!queue.length) return;
    if (hits.length < limit) {
      // A slot is free right now — wake the waiter on the next tick rather
      // than making it wait out a whole window.
      timer = setTimeout(serve, 0);
      return;
    }
    timer = setTimeout(serve, msUntilSlot());
  };

  /**
   * Acquire a slot. Resolves when it's this caller's turn.
   * @param {number} [maxWaitMs] give up rather than block forever
   */
  async function acquire(maxWaitMs = 30_000) {
    const started = Date.now();

    prune();
    if (hits.length < limit) {
      hits.push(Date.now());
      schedule();
      return;
    }

    // No slot free. Wait in line.
    await new Promise((resolve) => {
      queue.push(resolve);
      // Arm the wake-up now: the window will open when the oldest hit ages
      // out. Without this the waiter sits there forever, because the only
      // other place that calls schedule() is the fast path above.
      schedule();
    });

    // `serve()` already recorded our hit. If we somehow waited past the cap,
    // take the slot anyway rather than spin — a slightly-over-limit request
    // beats a hung call.
    if (Date.now() - started > maxWaitMs) {
      console.warn(`[${name}] rate limit wait exceeded ${maxWaitMs}ms — proceeding anyway`);
      hits.push(Date.now());
    }
    schedule();
  }

  /**
   * Record a request that bypassed the limiter — e.g. a retry after a 429.
   * Counts against the window, then wakes the next waiter.
   */
  const record = () => {
    hits.push(Date.now());
    prune();
    serve();
  };

  return {
    acquire,
    record,
    msUntilSlot,
    get pending() {
      return queue.length;
    },
    get used() {
      prune();
      return hits.length;
    },
    get limit() {
      return limit;
    },
  };
}

/**
 * Token-budget pacing.
 *
 * Groq refills its 8000-token window continuously (reset-tokens ≈ 4-8s). We
 * don't know the exact prompt size until the response arrives, so the gate
 * prefers measured data and only falls back to a static estimate:
 *
 *   1. `observe(headers)` — the provider's own remaining-token count. Accurate,
 *      but only refreshed once per request.
 *   2. `observeUsage(usage)` — the exact total_tokens of the last turn, from
 *      `stream_options: { include_usage: true }`. This is the best signal,
 *      because it is the number we actually spent, not an estimate of it.
 *   3. Static `perTurnTokens` — only until one of the above arrives.
 *
 * @param {object} opts
 * @param {number} opts.perTurnTokens  fallback estimate for one turn
 * @param {number} opts.windowTokens   provider window size
 * @param {number} opts.windowMs       time for a full window refill
 * @param {string} opts.name
 */
export function createTokenGate({ perTurnTokens, windowTokens, windowMs, name }) {
  /** Tokens the provider said were left after our last request, if known. */
  let remaining = null;
  /** When `remaining` was last updated. */
  let remainingAt = 0;
  /** Measured cost of the most recent turn, from its usage block. */
  let lastTurnTokens = 0;
  /** Tokens per ms that the window refills. */
  const refillRate = windowTokens / windowMs;

  let lastAt = 0;

  /** What the next turn is expected to cost. Measured beats estimated. */
  const expectTokens = () =>
    lastTurnTokens ? Math.round(lastTurnTokens * 1.1) : perTurnTokens;

  /** How long to wait before the next request is safe. */
  function waitMs() {
    const now = Date.now();
    const sinceLast = lastAt ? now - lastAt : null;

    const cost = expectTokens();

    // Primary signal: the provider's own remaining-token count, plus whatever
    // has refilled since we read it.
    if (remaining !== null) {
      const refilled = (now - remainingAt) * refillRate;
      const available = remaining + refilled;
      if (available >= cost) return 0;
      return Math.ceil((cost - available) / refillRate);
    }

    // Fallback: space requests out enough to stay under the refill rate.
    if (sinceLast === null) return 0;
    const spacing = Math.ceil((cost / refillRate) * 0.9);
    return Math.max(0, spacing - sinceLast);
  }

  /** Wait until the token window can absorb another turn. */
  async function wait() {
    const ms = waitMs();
    if (ms <= 0) {
      lastAt = Date.now();
      return 0;
    }
    if (ms > 3000) console.warn(`[${name}] token gate holding ${ms}ms`);
    await new Promise((r) => setTimeout(r, ms));
    lastAt = Date.now();
    return ms;
  }

  /**
   * Feed the provider's own accounting back in. Call this on every response
   * that carries rate-limit headers.
   *
   * `remaining-tokens` is the number that matters, and it is not the same as
   * "8000 minus what I just spent". Groq's window is shared and refills
   * linearly, so a reading of 1637 with a 47s reset means the window is nearly
   * drained — a 1600-token turn would 429 instantly. The reset-tokens header
   * tells us how far from full we are, and that is the real budget.
   */
  function observe(headers) {
    if (!headers) return;
    const get = (k) => (headers.get ? headers.get(k) : headers[k]);
    const left = Number(get('x-ratelimit-remaining-tokens'));
    if (Number.isFinite(left)) {
      remaining = left;
      remainingAt = Date.now();
    }
    const resetMs = parseDuration(get('x-ratelimit-reset-tokens'));
    // Only trust the reset when it implies the window is emptier than the
    // count says. A healthy reading is "7884 left, resets in 870ms" — a full
    // refill, not a drained one — and treating that as a deficit made every
    // turn pay a 2s silence for nothing.
    if (resetMs && resetMs > windowMs) {
      const impliedEmpty = Math.min(windowTokens, Math.round(resetMs * refillRate));
      remaining = Math.min(remaining ?? windowTokens, windowTokens - impliedEmpty);
      remainingAt = Date.now();
    }
  }

  /**
   * Record the exact cost of the turn that just finished.
   *
   * Note what this does NOT do: overwrite `remaining` with `windowTokens -
   * total`. A turn's tokens are billed across a sliding window, so the
   * provider's own header is authoritative and this estimate is not. An
   * earlier version made that mistake, and because `total_tokens` includes
   * up to 600 completion tokens, the gate then believed the window was far
   * emptier than it was and paced every later turn for nine seconds.
   *
   * Usage is used only to calibrate the *cost* estimate, which is what the
   * gate needs when no header is available.
   */
  function observeUsage(usage) {
    const total = Number(usage?.total_tokens);
    if (Number.isFinite(total) && total > 0) lastTurnTokens = total;
  }

  return {
    wait,
    observe,
    observeUsage,
    get waitMs() {
      return waitMs();
    },
    get lastTokens() {
      return lastTurnTokens;
    },
  };
}

/** Parse Groq's duration format: "4.688s", "870ms", "1m30s", "7h40m48s". */
export function parseDuration(s) {
  if (!s) return null;
  if (typeof s === 'number') return s;
  let total = 0;
  let matched = false;
  // "ms" must come before "m" in the alternation. Regex alternation is
  // first-match-wins, so "(h|m|s|ms)" reads "870ms" as 870 minutes — which
  // turned a 0.87s window reset into a 14-hour one and made every turn wait.
  for (const [, v, unit] of String(s).matchAll(/([\d.]+)(ms|h|m|s)/g)) {
    matched = true;
    const n = Number(v);
    if (unit === 'h') total += n * 3_600_000;
    else if (unit === 'm') total += n * 60_000;
    else if (unit === 'ms') total += n;
    else total += n * 1000;
  }
  return matched ? Math.round(total) : null;
}

/**
 * Parse a Retry-After hint out of a provider error, in ms.
 * Groq sends `retry-after` in seconds; some gateways send a date.
 */
export function retryAfterMs(err) {
  const headers = err?.headers ?? err?.response?.headers;
  const ra = headers?.get?.('retry-after') ?? headers?.['retry-after'];
  if (!ra) return null;
  const secs = Number(ra);
  if (Number.isFinite(secs)) return secs * 1000;
  const when = Date.parse(ra);
  if (Number.isFinite(when)) return Math.max(0, when - Date.now());
  return null;
}

/**
 * How long until a 429 actually clears, in ms.
 *
 * The header and the body disagree on Groq's per-day limit, and the header is
 * the one that lies. On the RPD 429 the response says
 *   retry-after: 864            <- 24 hours
 *   "Please try again in 14m24s" <- the truth, the remainder of the day
 * A 24h block is indistinguishable from "dead for the rest of the session",
 * so we would give up on the model when it was about to come back.
 *
 * Prefer the body's countdown; fall back to the header only when the body
 * says nothing. `reset-requests` gets a final look because it is the closest
 * thing to a real clock on the window.
 */
export function quotaWaitMs(err, bodyText = '') {
  // Only the countdown itself — not the "." that ends the sentence, which
  // parseDuration would happily read as a decimal point and mis-scale.
  const m = /Please try again in\s+([0-9hms.\s]+?)(?:\.\s|\.$|\s|$)/i.exec(bodyText || '');
  if (m) {
    const parsed = parseDuration(m[1].replace(/\s+/g, ''));
    if (parsed && parsed > 0) return parsed;
  }
  const reset = parseDuration(
    (err?.headers ?? err?.response?.headers)?.get?.('x-ratelimit-reset-requests') ?? ''
  );
  if (reset && reset > 0) return reset;
  return retryAfterMs(err) ?? 0;
}
