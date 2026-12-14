import { randomUUID } from 'node:crypto';

/**
 * One phone call = one Session.
 * Deliberately in-memory: the logbook dies with the call. That's the story.
 */
export class Session {
  constructor({ sessionId, callSid, from, to }) {
    this.sessionId = sessionId ?? randomUUID();
    this.callSid = callSid;
    this.from = from;
    this.to = to;

    this.history = [];        // [{role:'user'|'assistant', content}]
    this.trust = 50;          // 0..100 — server-owned, never LLM-owned
    this.beat = 1;            // 1..5
    this.logbook = [];        // memories the caller volunteered
    this.turnsInBeat = 0;
    this.turnCount = 0;
    this.interrupts = [];     // timestamps, rolling 60s window
    this.lastSpeechAt = Date.now();
    this.correctionCount = 0; // how many times caller corrected the year
    this.ended = false;
    this.hungUp = false;      // set when the socket closes; stops the silence watchdog
    this.startedAt = Date.now();

    // The in-flight turn's abort handle. Interrupts flip this so a half-spoken
    // reply is dropped rather than talking over the caller.
    this.activeToken = null;

    this.silenceTimer = null;
  }

  get elapsedSec() {
    return Math.round((Date.now() - this.startedAt) / 1000);
  }

  addTurn(role, content) {
    this.history.push({ role, content });
    // keep the window bounded so latency and cost stay sane
    if (this.history.length > 40) this.history.splice(0, this.history.length - 40);
  }

  adjustTrust(delta, reason) {
    const before = this.trust;
    this.trust = Math.max(0, Math.min(100, this.trust + delta));
    if (delta !== 0) {
      console.log(
        `[trust] ${before} -> ${this.trust} (${delta > 0 ? '+' : ''}${delta}) ${reason}`
      );
    }
  }

  /** Rolling count of interrupts in the last 60 seconds. */
  interruptsInLastMinute() {
    const cutoff = Date.now() - 60_000;
    this.interrupts = this.interrupts.filter((t) => t > cutoff);
    return this.interrupts.length;
  }

  remember(noun) {
    const clean = String(noun ?? '').trim();
    if (!clean || clean.length < 3) return;
    if (this.logbook.includes(clean)) return;
    this.logbook.push(clean);
    if (this.logbook.length > 20) this.logbook.shift();
  }

  advanceBeat() {
    if (this.beat >= 5) return;
    this.beat += 1;
    this.turnsInBeat = 0;
    console.log(`[beat] advanced to ${this.beat}`);
  }

  ending() {
    if (this.trust >= 70) return 'gentle';
    if (this.trust >= 30) return 'rounds';
    return 'static';
  }

  snapshot() {
    return {
      sessionId: this.sessionId,
      from: this.from,
      trust: this.trust,
      beat: this.beat,
      ending: this.ending(),
      logbook: this.logbook,
      turns: this.turnCount,
      elapsedSec: this.elapsedSec,
      interruptsLastMin: this.interruptsInLastMinute(),
      transcript: this.history.map((h) => ({ role: h.role, text: h.content })),
    };
  }
}

/** Process-wide registry. A dropped socket must not lose the story. */
export const sessions = new Map();
