import express from 'express';
import { WebSocketServer } from 'ws';
import twilio from 'twilio';
import OpenAI from 'openai';
import 'dotenv/config';

import { Session, sessions } from './src/session.js';
import {
  composeSystemPrompt,
  scoreTrust,
  shouldHesitate,
  cleanReply,
  parseMemories,
  splitMemories,
  offlineReply,
  MEMORY_PROMPT,
} from './src/prompt.js';
import { createLimiter, createTokenGate, parseDuration, retryAfterMs, quotaWaitMs } from './src/ratelimit.js';

const {
  PORT = 3000,
  HOSTNAME = '',
  LLM_PROVIDER = 'groq',
  LLM_BASE_URL = '',
  LLM_MODEL = '',
  GROQ_API_KEY = '',
  GEMINI_API_KEY = '',
  OPENAI_API_KEY = '',
  OPENAI_MODEL = 'gpt-4o-mini',
  TTS_PROVIDER = 'ElevenLabs',
  TTS_VOICE = 'UgBBYS2sOqTuMpoF3BR0',
  STT_PROVIDER = 'Deepgram',
  STT_MODEL = 'nova-3-general',
  STT_HINTS = 'lighthouse,Fresnel,tender,fog signal,keeper,logbook,Bellweather,Ilse',
} = process.env;

// Everything from process.env is a STRING. Doing arithmetic on these directly
// silently concatenates: '700' + 0.27 -> "7000.27", i.e. a 700-second sleep
// instead of 700ms. Parse once, here, and never again.
const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const TURN_MIN_SILENCE = num(process.env.TURN_MIN_SILENCE, 600);
const HESITATION_MIN = num(process.env.HESITATION_MIN, 700);
const HESITATION_MAX = num(process.env.HESITATION_MAX, 1100);
const FORCE_ADVANCE_TURNS = num(process.env.FORCE_ADVANCE_TURNS, 6);

if (!HOSTNAME) console.warn('[warn] HOSTNAME missing — TwiML will point at localhost.');

// ── LLM providers ───────────────────────────────────────────────────────────
// Everything here speaks the OpenAI chat-completions dialect, so the call site
// never changes. Order matters: first entry is primary, the rest are failover.
// Latency is the whole ballgame in voice, so Groq leads — it's also free.

function buildProviders() {
  const list = [];

  const groqKey = GROQ_API_KEY || (LLM_PROVIDER === 'groq' ? OPENAI_API_KEY : '');
  if (groqKey) {
    list.push({
      name: 'groq',
      client: new OpenAI({ apiKey: groqKey, baseURL: 'https://api.groq.com/openai/v1' }),
      model: LLM_PROVIDER === 'groq' && LLM_MODEL ? LLM_MODEL : 'llama-3.3-70b-versatile',
    });
  }

  if (GEMINI_API_KEY) {
    list.push({
      name: 'gemini',
      client: new OpenAI({
        apiKey: GEMINI_API_KEY,
        baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      }),
      model: 'gemini-2.5-flash',
    });
  }

  // Only include OpenAI if it's explicitly chosen. A key with no credits in the
  // chain means every Groq hiccup waits for a 429 before recovering.
  if (LLM_PROVIDER === 'openai' && OPENAI_API_KEY && OPENAI_API_KEY.startsWith('sk-')) {
    list.push({
      name: 'openai',
      client: new OpenAI({ apiKey: OPENAI_API_KEY }),
      model: OPENAI_MODEL,
    });
  }

  return list;
}

// ── Rate limiting ───────────────────────────────────────────────────────────
// SIZED TO MEASURED LIMITS, NOT DOCUMENTED ONES.
//
// The docs and the API disagree, and the API wins. Read straight off Groq's
// response headers on this account:
//
//   x-ratelimit-limit-requests: 100          x-ratelimit-reset-requests: 7h40m48s
//   x-ratelimit-limit-tokens:   8000         x-ratelimit-reset-tokens:   4.688s
//
// So: 100 requests per HOUR (not 10 per minute), and an 8000-token window that
// refills in under five seconds. Requests are not the constraint — a 12-turn
// call spends 12 of its 100. Tokens are.
//
// An earlier version of this file assumed 10 RPM and throttled to 3 requests
// per 20 seconds. That imposed a ~7s penalty per turn for no reason, and every
// penalty was a caller listening to silence. The hourly limiter below is the
// real cap; the token gate handles pacing within a call.
//
// If you upgrade to a paid tier, raise these and the silence goes away.
const RPM_LIMIT = num(process.env.LLM_RPM_LIMIT, 100);
const RPM_WINDOW_MS = num(process.env.LLM_RPM_WINDOW_MS, 3_600_000);

// Memory extraction gets its own bucket. It runs *after* Marlow has started
// speaking, so it never blocks the caller — and a separate limit stops it from
// eating the budget the reply needs.
const MEMORY_RPM_LIMIT = num(process.env.MEMORY_RPM_LIMIT, 60);
const MEMORY_RPM_WINDOW_MS = num(process.env.MEMORY_RPM_WINDOW_MS, 3_600_000);

// Token pacing. `LLM_TURN_TOKENS` is the measured cost of one turn: system
// prompt (~900) + history (~1200) + reply (~300). Deliberately generous — if
// we underestimate we 429, and a 429 costs more than a 300ms wait.
const TURN_TOKENS = num(process.env.LLM_TURN_TOKENS, 2400);
const TOKEN_WINDOW = num(process.env.LLM_TOKEN_WINDOW, 8000);
const TOKEN_WINDOW_MS = num(process.env.LLM_TOKEN_WINDOW_MS, 10_000);

// Memory extraction is a simple extraction job, not a character job — it can
// run on a much smaller (and cheaper, and faster) model than the one Marlow
// speaks with. Point this at a small model to cut cost and RPM pressure.
const MEMORY_MODEL = (process.env.MEMORY_MODEL || '').trim();

const limiter = createLimiter({
  limit: RPM_LIMIT,
  windowMs: RPM_WINDOW_MS,
  name: 'llm',
});

const memoryLimiter = createLimiter({
  limit: MEMORY_RPM_LIMIT,
  windowMs: MEMORY_RPM_WINDOW_MS,
  name: 'memory',
});

// When a provider's daily request quota is gone, no amount of waiting helps.
// Once we learn that we stop trying that provider until its reset — every
// turn would otherwise burn the full turn budget before timing out to dead
// air. Per-provider, because each vendor has its own daily allowance: Groq
// running out says nothing about Gemini.
const quotaExhaustedUntil = Object.create(null);

// Within a call, tokens — not requests — are what run out. This paces turns
// against the provider's own remaining-token headers when they're available.
const tokenGate = createTokenGate({
  perTurnTokens: TURN_TOKENS,
  windowTokens: TOKEN_WINDOW,
  windowMs: TOKEN_WINDOW_MS,
  name: 'llm-tokens',
});

console.log(
  `[llm] rate limit: ${RPM_LIMIT}/${Math.round(RPM_WINDOW_MS / 60000)}min for replies, ` +
    `${MEMORY_RPM_LIMIT}/${Math.round(MEMORY_RPM_WINDOW_MS / 60000)}min for memory; ` +
    `token gate ${TURN_TOKENS}/${TOKEN_WINDOW} per ${TOKEN_WINDOW_MS / 1000}s`
);

const providers = buildProviders();
if (!providers.length) {
  console.warn('[warn] No LLM provider configured — Marlow will only speak fallback lines.');
} else {
  console.log(`[llm] providers: ${providers.map((p) => `${p.name}/${p.model}`).join(' -> ')}`);
}

/** Try each provider in order. Returns { content, provider, ms } or throws. */
async function chat(messages, opts = {}) {
  let lastErr;
  // opts.single = best-effort work (memory extraction). Trying every provider
  // there just queues a doomed request behind a dead key.
  const list = opts.single ? providers.slice(0, 1) : providers;
  for (const p of list) {
    try {
      // Wait for a rate-limit slot before hitting the provider. A 2s wait is
      // inaudible in context; a 429 that falls through to the canned reply is
      // not. Memory extraction gets its own bucket so it can't starve a reply.
      const gate = opts.limiter ?? limiter;
      await gate.acquire();

      const t0 = Date.now();
      const body = {
        model: opts.model || p.model,
        messages,
        temperature: opts.temperature ?? 0.85,
        max_tokens: opts.maxTokens ?? 220,
      };
      // json mode is optional: some free models reject it outright
      if (opts.json) body.response_format = { type: 'json_object' };
      if (/gpt-oss/.test(p.model)) body.reasoning_effort = 'low';

      const r = await p.client.chat.completions.create(body);
      const ms = Date.now() - t0;
      if (ms > 1200) console.warn(`[llm] ${p.name} slow: ${ms}ms`);
      // Memory is cheap; only the reply path feeds the token gate, because
      // only the reply path is pacing against a caller's patience.
      return { content: r.choices?.[0]?.message?.content ?? '', provider: p.name, ms };
    } catch (err) {
      lastErr = err;
      const code = err.status ?? err.code ?? '';
      console.warn(`[llm] ${p.name} failed (${code}): ${String(err.message).slice(0, 120)}`);

      // A rate-limit rejection means we burned the window. Hold the slot and
      // wait it out rather than immediately burning the next provider too.
      if (code === 429) {
        const bodyText = String(err?.error?.message ?? err?.message ?? '');
        const wait = quotaWaitMs(err, bodyText);
        // Same rule as the reply path: a daily quota is not something to wait
        // out. Marking it here also keeps memory extraction from spending one
        // doomed request per turn while the reply path has already given up.
        if (wait > 60_000) {
          quotaExhaustedUntil[p.name] = Date.now() + wait;
          console.warn(
            `[llm] ${p.name} daily request quota exhausted (resets in ${Math.round(wait / 60000)}min) — memory extraction skipped`
          );
          continue;
        }
        console.warn(`[llm] rate limited — waiting ${wait || 3000}ms before failover`);
        (opts.limiter ?? limiter).record();
        await new Promise((r) => setTimeout(r, Math.min(wait || 3000, 8000)));
      }
    }
  }
  throw lastErr ?? new Error('no provider available');
}

/**
 * True when every configured provider is out of daily quota right now.
 * Used to short-circuit memory extraction as well as replies.
 */
function allProvidersExhausted() {
  return providers.length > 0 && providers.every((p) => (quotaExhaustedUntil[p.name] ?? 0) > Date.now());
}

/**
 * Is this fragment worth synthesizing? Models truncate mid-thought and emit
 * bare punctuation. Sending "—" to TTS produces silence the caller reads as a
 * dropped line, so drop fragments that carry no words.
 */
function speakable(fragment) {
  if (!fragment) return false;
  return /\w{2,}/.test(fragment);
}

/**
 * Fail fast instead of hanging. A stalled upstream request otherwise leaves the
 * caller in dead air with no log line — the worst possible failure in voice.
 */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Stream a reply, forwarding sentences to Twilio as they complete.
 *
 * Why sentences and not tokens: Conversation Relay would re-synthesize on every
 * token, which sounds choppy and costs more. Batching to sentence boundaries
 * keeps prosody natural while still cutting time-to-first-audio to ~400ms.
 *
 * Returns { text, provider, firstTokenMs }.
 */
async function streamReply(ws, messages, token, session, utterance = '') {
  let lastErr;

  for (const p of providers) {
    const t0 = Date.now();
    let firstTokenMs = null;
    let full = '';
    let buffer = '';
    let finishReason = '';

    try {
      // If this provider's daily quota is gone there is nothing to wait for —
      // skip it entirely rather than parking the call for a reset that is
      // hours away. Other providers keep their own quotas, so this is a
      // per-provider check, not a global give-up.
      if (quotaExhaustedUntil[p.name] > Date.now()) continue;

      // Two gates, in order of what actually bites:
      //   1. the hourly request cap — rarely hit, but catastrophic if it is
      //   2. the token window — hit on every turn of a long call
      // Waiting here means the caller hears Marlow think; failing here means
      // the caller hears the canned fallback line, which is the difference
      // between a character and a system message.
      await limiter.acquire();
      const tokenWait = await tokenGate.wait();
      if (tokenWait > 800) console.log(`[llm] token gate paced ${tokenWait}ms`);

      const body = {
        model: p.model,
        messages,
        temperature: 0.85,
        // A voice turn is ~40 words. The extra headroom is for reasoning
        // tokens, which count against the same budget and will otherwise
        // truncate the reply mid-sentence.
        max_tokens: 600,
        stream: true,
        // Without this the stream never reports token usage, and the token
        // gate is left guessing at the cost of each turn. With it, we get the
        // exact total_tokens for the request we just made.
        stream_options: { include_usage: true },
      };
      // Reasoning models (gpt-oss-*) spend the token budget on hidden analysis
      // before emitting a single content delta. At default effort that can eat
      // the whole reply. "low" cuts reasoning to a handful of tokens; "none" is
      // rejected with a 400 by Groq, so low is the floor.
      if (/gpt-oss/.test(p.model)) body.reasoning_effort = 'low';

      // withResponse() gives us the raw headers alongside the stream, so the
      // token gate can pace the *next* turn against what the provider says is
      // actually left in the window instead of a static guess.
      const raw = await p.client.chat.completions.create(body).withResponse();
      const stream = raw.data;
      const hdrs = raw.response?.headers;
      tokenGate.observe(hdrs);

      // Requests-left is a *daily* budget on the free tier. When it runs out
      // there is nothing to wait for, so say so plainly instead of letting the
      // caller discover it as dead air three turns later.
      const reqLeft = Number(hdrs?.get?.('x-ratelimit-remaining-requests'));
      const reqReset = parseDuration(hdrs?.get?.('x-ratelimit-reset-requests'));
      if (Number.isFinite(reqLeft) && reqLeft <= 3) {
        console.warn(
          `[llm] only ${reqLeft} requests left on the daily quota` +
            (reqReset ? ` (resets in ${Math.round(reqReset / 3600000)}h)` : '')
        );
      }

      // A half-open connection makes `for await` block forever with no error,
      // which is exactly how a turn disappears with no log. Abort if the stream
      // goes quiet for too long.
      const STALL_MS = 6000;
      let lastActivity = Date.now();
      const stallTimer = setInterval(() => {
        if (Date.now() - lastActivity > STALL_MS) {
          console.warn(`[llm] ${p.name} stream stalled ${STALL_MS}ms — aborting`);
          try { stream.controller?.abort?.(); } catch {}
        }
      }, 1000);

      // Once ANY text has gone to the socket we can never retry — the caller
      // would hear the same line twice. So hold the opening back until the
      // reply has proven itself viable, then stream freely.
      let committed = false;

      /**
       * Exactly what the caller heard, in order.
       *
       * `full` is the raw model output and is NOT the same thing: it includes
       * sentences the repetition guard dropped, and can include a half-finished
       * sentence that never got flushed. When a reply is truncated, storing
       * `full` in history means the next prompt believes Marlow said things he
       * never said — and he re-says them, which is the repeat bug wearing a
       * different hat. History must be the spoken transcript.
       */
      let spoken = '';

      /** How many repeated sentences this turn has dropped. See the guard. */
      let droppedThisTurn = 0;

      try {
        for await (const chunk of stream) {
          lastActivity = Date.now();
          if (token.aborted) {
            try { stream.controller?.abort?.(); } catch {}
            return { text: full, provider: p.name, firstTokenMs, aborted: true };
          }

          const fr = chunk.choices?.[0]?.finish_reason;
          if (fr) finishReason = fr;

          // The usage block arrives on the final chunk, which usually has no
          // delta. Capture it before the delta guard below.
          if (chunk.usage) tokenGate.observeUsage(chunk.usage);

          const delta = chunk.choices?.[0]?.delta?.content;
          if (!delta) continue;

          if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
          full += delta;
          buffer += delta;

          // ── Inline memory tags ──────────────────────────────────────────
          // The reply call emits memories as "[[m:fact]]" after the spoken
          // line. Those must never reach TTS. Strip complete tags as they
          // arrive; if a tag is still open, hold the buffer until it closes
          // rather than letting half of it slip into the audio.
          const openTag = buffer.indexOf('[[m:');
          if (openTag !== -1) {
            const closeTag = buffer.indexOf(']]', openTag);
            if (closeTag === -1) {
              // Tag still open — hold this text until it completes.
              continue;
            }
            const fact = buffer.slice(openTag + 4, closeTag).trim();
            if (fact) {
              for (const m of fact.split(';')) {
                const clean = m.trim();
                if (clean && clean.length <= 120) session?.remember(clean);
              }
            }
            buffer = buffer.slice(0, openTag) + buffer.slice(closeTag + 2);
          }
          // Any stray marker the model invented, e.g. "[[memory: ...]]".
          buffer = buffer.replace(/\[\[[^\]]{0,120}\]\]/g, '');

          // flush on sentence end, or if the buffer is getting long.
          // A trailing "—" is a trail-off, not a sentence boundary: flushing on it
          // sends a lone em-dash to TTS and Marlow just breathes into the phone.
          const m = buffer.match(/^(.*?[.!?…]+["'”’]?)(\s|$)/s);
          if (m) {
            const sentence = cleanReply(m[1]);
            buffer = buffer.slice(m[1].length);

            // Repetition guard. Small models loop, and a repeated line is the
            // most obvious tell that this isn't a person. Two checks: an exact
            // repeat of a question already asked, and a near-repeat of any
            // sentence already spoken.
            //
            // Both are *soft*: the first repeat in a turn is dropped, but if
            // the model's whole reply is a repeat, dropping every sentence
            // leaves the caller in silence — which is a worse failure than the
            // repetition. Past `droppedThisTurn` of 2, let it through.
            const repeatQ = session?.repeatsEarlierQuestion(sentence);
            const repeatP = !repeatQ && session?.repeatsEarlierPhrase(sentence);
            if ((repeatQ || repeatP) && droppedThisTurn < 2) {
              droppedThisTurn += 1;
              console.warn(
                `[llm] dropped repeated ${repeatQ ? 'question' : 'line'}: ${sentence.slice(0, 70)}`
              );
              continue;
            }
            if (repeatQ || repeatP) {
              // We already dropped two; the model has nothing new. Say this
              // one anyway rather than leave dead air, and nudge the prompt on
              // the next turn so it stops looping.
              console.warn(`[llm] accepting repeat to avoid silence: ${sentence.slice(0, 60)}`);
              session.nudge = 'Your last reply repeated yourself. Say something new.';
            }

            if (speakable(sentence) && (committed || (committed = true))) {
              sendText(ws, sentence + ' ', false);
              spoken += sentence + ' ';
            }
          } else if (buffer.length > 140) {
            // Too long to hold for a full stop. Break at the last comma so TTS
            // still gets a natural breath instead of cutting mid-word.
            const cut = Math.max(buffer.lastIndexOf(', '), buffer.lastIndexOf('; '));
            const at = cut > 60 ? cut + 1 : buffer.length;
            const sentence = cleanReply(buffer.slice(0, at));
            buffer = buffer.slice(at);
            if (speakable(sentence) && (committed || (committed = true))) {
              sendText(ws, sentence + ' ', false);
              spoken += sentence + ' ';
            }
          }
        }
      } finally {
        clearInterval(stallTimer);
      }

      // anything left in the buffer. If a memory tag was still open when the
      // stream ended, cut it at the "[[m:" — otherwise Marlow reads the marker
      // out loud, which is the worst possible failure for a character.
      const tailRaw = buffer.replace(/\[\[[^\]]*$/, '');
      const tail = cleanReply(tailRaw);
      if (speakable(tail)) {
        sendText(ws, tail, false);
        spoken += tail + ' ';
      }

      const ms = Date.now() - t0;
      if (firstTokenMs > 1200) console.warn(`[llm] ${p.name} slow first token: ${firstTokenMs}ms`);

      // The model ran out of tokens mid-thought, or produced nothing audible.
      // If we haven't spoken a word yet it's safe to try the next provider — but
      // do NOT emit last:true before retrying, or the client thinks the turn is
      // over and waits for audio that never comes.
      const { text } = splitMemories(cleanReply(full));
      const unusable = !speakable(text) || finishReason === 'length';
      if (unusable && !committed) {
        console.warn(
          `[llm] ${p.name} unusable (${text.length} chars, finish=${finishReason || '?'}): ${text.slice(0, 60)}`
        );
        continue;
      }
      if (unusable) {
        // We already spoke. A truncated line beats a repeated one.
        console.warn(`[llm] ${p.name} truncated after speaking — keeping partial`);
      }
      sendText(ws, '', true);
      // Return the transcript, not the raw stream. They diverge exactly when
      // the repetition guard dropped a sentence or the reply was cut short.
      const heard = splitMemories(spoken).text;
      return { text: heard || text, provider: p.name, firstTokenMs, ms };
    } catch (err) {
      lastErr = err;
      // If we already spoke part of this reply, do NOT retry — the caller would
      // hear the same line twice from two different models.
      if (full.length > 0) {
        console.warn(`[llm] ${p.name} broke mid-stream after ${full.length} chars: ${err.message}`);
        sendText(ws, '', true);
        return {
          text: splitMemories(spoken).text || cleanReply(full),
          provider: p.name,
          firstTokenMs,
          partial: true,
        };
      }
      const code = err.status ?? err.code ?? '';
      console.warn(`[llm] ${p.name} failed (${code}): ${String(err.message).slice(0, 120)}`);

      // Rate limited. The right response depends entirely on WHICH limit.
      //
      //   tokens  — refills in seconds. Wait the deficit out; the caller hears
      //             Marlow think for a moment and the call continues.
      //   requests — a DAILY budget on the free tier. Waiting is pointless:
      //             the reset is hours away. Blocking on it parks the call for
      //             the whole turn budget and then times out to dead air, so
      //             on a request-limit 429 we do not wait at all. We fall
      //             through to the offline script (see below) and let the
      //             call finish as a character rather than die as an error.
      if (code === 429) {
        limiter.record();

        const hdrs = err.headers ?? err.response?.headers;
        // Read the countdown out of the error text, not just retry-after: on
        // the per-day limit Groq's header says 24h while the body says the
        // rest of the day. Believing the header buries the provider for the
        // session when it was minutes from coming back.
        const bodyText = String(err?.error?.message ?? err?.message ?? '');
        const wait = quotaWaitMs(err, bodyText);
        const isDailyQuota = wait > 60_000;

        if (isDailyQuota) {
          console.warn(
            `[llm] ${p.name} daily request quota exhausted ` +
              `(resets in ${Math.round(wait / 60000)}min) — skipping it, trying the next provider`
          );
          quotaExhaustedUntil[p.name] = Date.now() + wait;
          continue;
        }

        console.warn(`[llm] rate limited — waiting ${wait || 1500}ms before failover`);
        await new Promise((r) => setTimeout(r, wait || 1500));
      }
    }
  }

  // Every provider failed or produced nothing. Never leave the caller in dead
  // air: say one plain line and close the turn properly.
  console.warn('[llm] no provider produced a usable reply:', lastErr?.message ?? 'empty output');

  // If EVERY provider's daily quota is gone, this is not a transient error —
  // it will fail for every remaining turn of the call. So rather than bark
  // "...Aye." twelve times, hand off to the offline script: short, in-character
  // lines with no LLM behind them. The call survives, keeps its shape, and
  // still ends on a trust-gated ending instead of identical apologies.
  const allExhausted = allProvidersExhausted();

  if (allExhausted) {
    // Per-beat, monotonic cursor. turnsInBeat resets when the beat advances,
    // which made the offline script repeat its opening line across a beat
    // boundary; a single global counter would instead skip the start of a
    // later beat.
    const key = session.beat;
    const at = (session.offlineCursor[key] = (session.offlineCursor[key] ?? -1) + 1);
    const offline = offlineReply(session, utterance, session.beat, session.ending(), at, session.trust);
    sendText(ws, offline, false);
    sendText(ws, '', true);
    return { text: offline, provider: 'offline-script', firstTokenMs: null, fallback: true };
  }

  sendText(ws, '...Aye.', false);
  sendText(ws, '', true);
  return { text: '...Aye.', provider: 'fallback', firstTokenMs: null, fallback: true };
}

/**
 * Pull durable facts out of what the caller just said.
 *
 * This used to be a second LLM call per turn. On Groq's free tier — 7
 * requests per minute — that made long calls impossible: an 8-turn call
 * wanted 16 requests and every turn after the third stalled.
 *
 * Memories now ride along with the reply itself, appended as "[[m:fact]]"
 * and stripped from the audio as it streams past. This function is the
 * fallback path for when that inline marker doesn't appear — it costs a
 * request, so it only runs when the inline extraction found nothing AND the
 * utterance looks like it carries a fact.
 */
async function extractMemories(session, utterance) {
  if (!utterance || utterance.length < 12) return;

  // Every provider is out of daily quota. One request per qualifying turn
  // would each burn an 8s cap on a 429 — pure dead air for a fact nobody
  // needs this second. The next call starts fresh once the quota is back.
  if (allProvidersExhausted()) return;

  // Cheap pre-filter: if there's no third-person noun and no possessive, there
  // is almost certainly no durable fact in here. Saves a request on most turns.
  const mightContainFact =
    /\b(my|mine|our|ours)\b/i.test(utterance) ||
    /\b(he|she|they|his|her|their)\b/i.test(utterance) ||
    /\b(name|job|works?|lives?|father|mother|wife|husband|son|daughter|brother|sister|died|lost|from|in \d{4})\b/i.test(
      utterance
    );
  if (!mightContainFact) return;

  try {
    // No response_format here. Groq's json_object mode rejects prompts it can't
    // satisfy with a 400, and the fallback chain then hammers a provider with no
    // credits. parseMemories() already tolerates prose and stray fences.
    const { content } = await chat(
      [
        { role: 'system', content: MEMORY_PROMPT },
        { role: 'user', content: utterance },
      ],
      { temperature: 0.1, maxTokens: 160, single: true, model: MEMORY_MODEL, limiter: memoryLimiter }
    );
    for (const m of parseMemories(content)) session.remember(m);
  } catch {
    /* memory is best-effort */
  }
}

// ── HTTP ────────────────────────────────────────────────────────────────────

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());

const xmlEscape = (s) =>
  String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

/** Twilio hits this when the call connects. Returns TwiML that hands audio to Conversation Relay. */
app.post('/twiml', (req, res) => {
  // Hosted deployments sit behind a proxy that rewrites Host to an internal
  // name and sets its own HOSTNAME env var. The public origin arrives in
  // x-wb-base-url, which also carries the share code. Fall back to the
  // configured HOSTNAME for ngrok / local development.
  let publicHost = HOSTNAME;
  let code = req.query.sharecode || req.get('x-wb-share-code') || '';
  const wbBase = req.get('x-wb-base-url');
  if (wbBase) {
    try {
      const u = new URL(wbBase);
      if (u.host) publicHost = u.host;
      code = u.searchParams.get('sharecode') || code;
    } catch {}
  }

  // Both the WebSocket and the Connect action need the share code, or Relay
  // gets a 403 the moment it tries to open /ws.
  const accessQuery = code ? `?sharecode=${encodeURIComponent(code)}` : '';

  const wssUrl = `wss://${publicHost}/ws${accessQuery}`;
  const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="https://${publicHost}/call-ended${accessQuery}">
    <ConversationRelay
      url="${wssUrl}"
      welcomeGreeting="Bellweather Light. Marlow speaking."
      welcomeGreetingInterruptible="speech"
      ttsProvider="${TTS_PROVIDER}"
      voice="${TTS_VOICE}"
      transcriptionProvider="${STT_PROVIDER}"
      speechModel="${STT_MODEL}"
      hints="${xmlEscape(STT_HINTS)}"
      interruptible="speech"
      interruptSensitivity="medium"
      dtmfDetection="true"
      reportInputDuringAgentSpeech="none"
      turnMinSilence="${TURN_MIN_SILENCE}"
      applicationReconnect="true" />
  </Connect>
</Response>`;
  res.type('text/xml').send(twiml);
});

/** Conversation Relay posts session info here when the Connect verb ends. */
app.post('/call-ended', (req, res) => {
  console.log('[call-ended]', JSON.stringify(req.body, null, 2));
  res.sendStatus(200);
});

/** Twilio call status events (initiated, ringing, answered, completed...). */
app.post('/call-status', (req, res) => {
  const { CallSid, CallStatus, CallDuration } = req.body;
  console.log(`[call-status] ${CallSid} ${CallStatus}${CallDuration ? ` (${CallDuration}s)` : ''}`);
  res.sendStatus(200);
});

/** Debug view — for the demo video only. Never expose this publicly for real. */
app.get('/debug', (req, res) => {
  const latest = [...sessions.values()].sort((a, b) => b.startedAt - a.startedAt)[0];
  if (!latest) return res.type('html').send('<pre>no active session</pre>');
  res.type('html').send(`<!doctype html>
<html><head><meta charset="utf-8"><title>Marlow</title>
<style>
  body{font:14px/1.5 ui-monospace,monospace;background:#0b0b0d;color:#e8e6e1;padding:24px;max-width:760px}
  .row{display:flex;gap:16px;margin-bottom:16px}
  .box{border:1px solid #2a2a2e;padding:12px 16px;flex:1}
  .k{color:#7a7a80;font-size:11px;letter-spacing:.08em;text-transform:uppercase}
  .v{font-size:26px}
  .bar{height:4px;background:#1c1c20;margin-top:8px}
  .fill{height:100%;background:#c9a227;transition:width .4s}
  .t{padding:6px 0;border-bottom:1px solid #1c1c20}
  .u{color:#8fb8de}.a{color:#e8e6e1}
</style></head><body>
<h3 style="margin-top:0">BELLWEATHER LIGHT — session</h3>
<div class="row">
  <div class="box"><div class="k">trust</div><div class="v" id="trust">–</div><div class="bar"><div class="fill" id="fill" style="width:0%"></div></div></div>
  <div class="box"><div class="k">beat</div><div class="v" id="beat">–</div></div>
  <div class="box"><div class="k">ending</div><div class="v" id="ending">–</div></div>
</div>
<div class="row">
  <div class="box"><div class="k">logbook</div><div id="log" style="margin-top:6px">–</div></div>
</div>
<div class="box"><div class="k">transcript</div><div id="tr" style="margin-top:8px"></div></div>
<script>
async function tick(){
  try{
    const r = await fetch('/debug.json'); const s = await r.json();
    if(!s.sessionId) return;
    trust.textContent = s.trust; fill.style.width = s.trust + '%';
    beat.textContent = s.beat + ' / 5'; ending.textContent = s.ending;
    log.innerHTML = s.logbook.length ? s.logbook.map(m=>'· '+m).join('<br>') : '–';
    tr.innerHTML = s.transcript.map(t=>'<div class="t '+ (t.role==='user'?'u':'a') +'">'+(t.role==='user'?'CALLER  ':'MARLOW  ')+t.text+'</div>').join('');
  }catch(e){}
}
tick(); setInterval(tick, 700);
</script></body></html>`);
});

app.get('/debug.json', (req, res) => {
  const latest = [...sessions.values()].sort((a, b) => b.startedAt - a.startedAt)[0];
  res.json(latest ? latest.snapshot() : {});
});

app.get('/health', (req, res) => res.json({ ok: true, sessions: sessions.size }));

const server = app.listen(PORT, () => {
  console.log(`[http] http://localhost:${PORT}  (twiml: /twiml)`);
  if (HOSTNAME) console.log(`[http] public: https://${HOSTNAME}/twiml`);
});

// ── WebSocket (Conversation Relay) ──────────────────────────────────────────

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  let session = null;

  // Conversation Relay can deliver a second `prompt` before we've finished
  // speaking the first one. Without serialisation both turns run in parallel:
  // two streams, two `last:true` markers, and Marlow says two different things
  // at once. Queue every turn onto one chain so they can never interleave.
  let chain = Promise.resolve();

  ws.on('message', async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    switch (msg.type) {
      case 'setup': {
        const existing = sessions.get(msg.sessionId);
        if (existing) {
          // applicationReconnect — resume the same story, don't restart it
          session = existing;
          console.log(`[ws] reconnected to ${msg.sessionId} at beat ${session.beat}`);
        } else {
          session = new Session({
            sessionId: msg.sessionId,
            callSid: msg.callSid,
            from: msg.from,
            to: msg.to,
          });
          sessions.set(session.sessionId, session);
          console.log(`[ws] new call ${msg.sessionId} from ${msg.from}`);
        }
        break;
      }

      case 'prompt': {
        console.log(`[ws] prompt (last=${msg.last}): ${String(msg.voicePrompt).slice(0, 60)}`);
        if (!session || !msg.voicePrompt) break;
        // partial transcripts: ignore until the caller finishes
        if (msg.last === false) break;
        const target = session;
        const text = msg.voicePrompt;
        // .catch here, not just inside handleUtterance: a rejected link in the
        // chain would swallow every later turn on the call, silently.
        chain = chain.then(() => handleUtterance(ws, target, text)).catch((e) => {
          console.error('[queue] turn failed:', e?.stack ?? e);
        });
        break;
      }

      case 'interrupt': {
        if (session?.activeToken) session.activeToken.aborted = true;
        if (session) {
          session.interrupts.push(Date.now());
          // being talked over twice a minute is a pattern, not an accident
          if (session.interruptsInLastMinute() >= 2) {
            session.adjustTrust(-5, 'repeated interruption');
          }
        }
        console.log('[ws] interrupted:', msg.utteranceUntilInterrupt ?? '');
        break;
      }

      case 'dtmf':
        console.log('[ws] dtmf:', msg.digit);
        break;

      case 'error':
        console.error('[ws] relay error:', msg.description);
        break;

      default:
        break;
    }
  });

  ws.on('close', () => {
    if (session) {
      session.hungUp = true;
      console.log(`[ws] closed ${session.sessionId} (trust ${session.trust}, beat ${session.beat})`);
    }
  });
});

// ── Turn handling ───────────────────────────────────────────────────────────

async function handleUtterance(ws, session, utterance) {
  const started = Date.now();
  // The turn budget must be longer than the worst-case rate-limit wait plus a
  // healthy model turn — otherwise the watchdog fires while we're still
  // queueing for a slot, the caller hears "Sorry. Lost my thread there", and
  // then the real reply arrives and talks over it.
  //
  // Derived from the token gate rather than the request window: with a 100/hr
  // cap the request window is an hour long, and using that as the budget would
  // leave a caller in dead air for ten minutes before we gave up. The token
  // gate is the gate that actually fires, so budget for two of its cycles.
  const turnBudget = num(process.env.TURN_BUDGET_MS, TOKEN_WINDOW_MS * 2 + 15_000);
  try {
    await withTimeout(runTurn(ws, session, utterance), turnBudget, 'turn');
  } catch (err) {
    // A turn must never take the call down, and must never leave dead air.
    console.error(`[turn] failed after ${Date.now() - started}ms:`, err?.message ?? err);

    // Abort the in-flight turn so a late reply can't speak over the fallback.
    const t = session.activeToken;
    if (t) t.aborted = true;

    try {
      sendText(ws, '...Sorry. Lost my thread there.', false);
      sendText(ws, '', true);
    } catch {}
  }
}

async function runTurn(ws, session, utterance) {
  // Each turn gets its own abort token. A shared boolean would let turn N+1
  // clear the flag for turn N while it's still streaming.
  const token = { aborted: false };
  session.activeToken = token;

  session.lastSpeechAt = Date.now();
  session.turnCount += 1;
  session.turnsInBeat += 1;

  // 1. deterministic trust scoring — before the model, never by the model
  const { delta, reason } = scoreTrust(session, utterance);
  if (delta !== 0) session.adjustTrust(delta, reason);

  // 2. gated beat progression
  maybeAdvanceBeat(session, utterance);

  // 3. the deliberate hesitation — never on the first turn. Dead air right
  // after "hello?" reads as a broken line, not as a man deciding something.
  const hesitate = session.turnCount > 1 && shouldHesitate(utterance);
  const delay = hesitate
    ? Math.min(HESITATION_MAX, HESITATION_MIN + Math.random() * (HESITATION_MAX - HESITATION_MIN))
    : 0;
  if (delay) await sleep(delay);

  // 4. compose and call the model
  session.addTurn('user', utterance);
  const messages = [
    { role: 'system', content: composeSystemPrompt(session) },
    ...session.history.slice(-16),
  ];

  let reply = '';
  let lastProvider = 'none';
  // Snapshot the logbook length so we can tell whether the inline memory tags
  // produced anything this turn.
  const beforeLogbookLength = session.logbook.length;

  try {
    const r = await streamReply(ws, messages, token, session, utterance);
    reply = r.text;
    lastProvider = `${r.provider} ${r.firstTokenMs ?? '?'}ms`;
  } catch (err) {
    console.error('[llm] all providers failed:', err.message);
    reply = '...Sorry. The line is poor tonight.';
    sendText(ws, reply, false);
    sendText(ws, '', true);
  }

  if (!reply) reply = '...Aye.';
  if (token.aborted) {
    token.done = true;
    console.log(`[turn ${session.turnCount}] interrupted before speaking — dropped`);
    return;
  }

  // `reply` is the concatenation of raw deltas, so any trailing "[[m:fact]]"
  // survives here even though the stream loop already stripped it from audio.
  // Strip again before it reaches history, or the "ALREADY SAID" block in the
  // next prompt and the transcript both fill up with markers.
  reply = splitMemories(reply).text || reply.replace(/\[\[[^\]]{0,120}\]\]/g, '').trim();

  session.addTurn('assistant', reply);
  token.done = true;
  session.lastSpeechAt = Date.now(); // caller's quiet clock starts now, not at pickup

  // The reply call already carries memories inline (as "[[m:fact]]" tags,
  // stripped from the audio as it streams). Only spend a second request when
  // that produced nothing AND the caller seems to have shared something —
  // on a 7-RPM tier every request counts.
  if (session.logbook.length === beforeLogbookLength) {
    extractMemories(session, utterance).catch(() => {});
  }

  console.log(
    `[turn ${session.turnCount}] beat ${session.beat} trust ${session.trust} [${lastProvider}] :: ${reply}`
  );

  // 6. does the story end here?
  if (session.beat === 5 && !session.ended) {
    session.ended = true;
    const linger = session.ending() === 'gentle' ? 2200 : 1200;
    setTimeout(() => {
      if (ws.readyState === ws.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'end',
            handoffData: JSON.stringify({ ending: session.ending(), trust: session.trust }),
          })
        );
      }
    }, linger);
  }
}

function maybeAdvanceBeat(session, utterance) {
  const t = utterance.toLowerCase();

  // Beat 1 is the pickup. Marlow never leaves it on the caller's very first breath —
  // the silence before he engages is part of the character.
  if (session.beat === 1 && session.turnCount >= 2) {
    if (session.turnsInBeat >= 3 || /who are you|your name/.test(t)) session.advanceBeat();
  } else if (session.beat === 2 && session.turnsInBeat >= 3) {
    session.advanceBeat();
  } else if (session.beat === 3 && session.turnsInBeat >= 4) {
    session.advanceBeat();
  } else if (session.beat === 4 && session.turnsInBeat >= 2) {
    session.advanceBeat();
  }

  // never let a caller get stuck in a scene that has nowhere left to go
  if (session.turnsInBeat >= Number(FORCE_ADVANCE_TURNS) && session.beat < 5) {
    session.advanceBeat();
  }

  // trust opens the emotional peak early — but never skip straight from the pickup
  if (
    session.beat === 2 &&
    session.trust >= 40 &&
    session.turnsInBeat >= 2 &&
    session.turnCount >= 4
  ) {
    session.advanceBeat();
  }
}

function sendText(ws, token, last) {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(JSON.stringify({ type: 'text', token, last, interruptible: true, preemptible: true }));
}

function safeParse(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // model occasionally wraps in prose; grab the first JSON object
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {}
    }
    return { reply: raw.trim() };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Silence watchdog ────────────────────────────────────────────────────────
// Fires only when Marlow has finished speaking and the caller has genuinely gone
// quiet. Must not run while a turn is in flight — thinking time isn't silence.

const SILENCE_MS = 20_000;

setInterval(() => {
  for (const s of sessions.values()) {
    if (s.ended) continue;
    // A hung-up call isn't a silent caller. Draining trust here corrupts the
    // final state that /debug.json and the demo video read.
    if (s.hungUp) continue;
    if (s.activeToken && !s.activeToken.done) continue; // turn still running
    if (Date.now() - s.lastSpeechAt > SILENCE_MS) {
      s.lastSpeechAt = Date.now(); // don't nag repeatedly
      s.silenceCount = (s.silenceCount ?? 0) + 1;
      // one −3 per stretch of silence, not a drain every tick
      if (s.silenceCount <= 3) s.adjustTrust(-3, 'silence');
    }
  }
}, 5_000);
