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

    // One-shot correction injected into the next system prompt when the server
    // detects the model looping. Cleared by the prompt builder after use, so a
    // single bad turn doesn't haunt the rest of the call.
    this.nudge = '';

    // How many lines of the offline script each beat has spoken. A per-beat
    // cursor, not one global one: the script is indexed from the start of each
    // beat, so a global count would skip past the early lines of a late beat.
    this.offlineCursor = {};

    // Lines already used by the intent-aware offline responder, so a no-LLM
    // call does not answer the same question with the same words twice.
    this.offlineSeen = new Set();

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

  /**
   * Has Marlow already asked this exact question?
   *
   * Small models loop. Asking "Do you know the name of the ship?" twice in a
   * call reads as a broken recording, and it's the single most obvious way
   * for a voice agent to betray that it isn't a person. We detect the repeat
   * and force a different reply.
   *
   * @param {string} text a candidate reply
   * @returns {boolean} true if this reply repeats an earlier question
   */
  repeatsEarlierQuestion(text) {
    if (!text) return false;
    // Only questions can be "repeats" in the way that matters — a repeated
    // statement is a character beat, a repeated question is a glitch.
    const questions = String(text)
      .split(/(?<=[.!?…])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.endsWith('?'));
    if (!questions.length) return false;

    const seen = new Set();
    for (const h of this.history) {
      if (h.role !== 'assistant') continue;
      for (const s of String(h.content).split(/(?<=[.!?…])\s+/)) {
        const t = s.trim();
        if (t.endsWith('?')) seen.add(this._questionKey(t));
      }
    }
    if (!seen.size) return false;

    return questions.some((q) => seen.has(this._questionKey(q)));
  }

  /**
   * Has Marlow already used this exact phrase before?
   *
   * Catches the near-duplicate case the question matcher misses — the same
   * line reworded just enough to slip through.
   *
   * The important detail is that this runs *per sentence*, not per reply.
   * gpt-oss-20b likes to re-emit its whole last speech as one long run-on
   * ("Two cups set on the table, a soft ballad drifting from the radio, and
   * each night I still say goodnight—do you have someone...?"), and a whole-
   * reply comparison never matches because each run is worded slightly
   * differently. Comparing sentence against sentence does catch it: the first
   * clause is usually verbatim.
   */
  repeatsEarlierPhrase(text) {
    if (!text) return false;
    const words = this._orderedWords(text);
    if (words.length < 3) return false;

    const key = this._phraseKey(text);
    const target = key ? key.split(' ') : [];
    const need = target.length ? Math.max(3, Math.ceil(target.length * 0.6)) : 0;

    // The opening comparison runs on the *ordered* words — a sorted key cannot
    // answer "does this line start the same way". Three words, not five: the
    // model recycles the opening but slips extra description into the middle
    // ("Two cups set on the table" vs "Two cups set on the table, a soft
    // ballad..."), so a longer prefix window just stops matching.
    const opening = words.slice(0, 2).join(" ");
    const canPrefix = words.length >= 4;

    for (const h of this.history) {
      if (h.role !== 'assistant') continue;
      for (const s of String(h.content).split(/(?<=[.!?…—])\s+/)) {
        const otherWords = this._orderedWords(s);
        if (!otherWords.length) continue;

        if (canPrefix && otherWords.slice(0, 2).join(" ") === opening) return true;

        if (!need) continue;
        const other = new Set(otherWords);
        let hit = 0;
        for (const w of target) if (other.has(w)) hit++;
        if (hit >= need) return true;
      }
    }
    return false;
  }

  /** Normalise a question so trivial differences still count as the same one. */
  _questionKey(q) {
    return String(q)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\b(a|an|the|do|does|did|is|are|you|your|me|my|to)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Fingerprint of the significant words in a line, order-independent. */
  _phraseKey(text) {
    const words = this._orderedWords(text);
    if (words.length < 4) return '';
    return [...new Set(words)].sort().join(' ');
  }

  /**
   * Significant words in the order they were said.
   *
   * Needed separately from _phraseKey because that one sorts: a sorted key can
   * tell you two lines share words, but not that one line *opens* the same way
   * as another, and the opening is what gives away a recycled reply.
   */
  _orderedWords(text) {
    return String(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .split(/\s+/)
      .filter((w) => w.length > 3);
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
