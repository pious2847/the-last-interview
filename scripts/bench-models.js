#!/usr/bin/env node
/**
 * Streaming latency benchmark for Groq models.
 *
 * Latency is the whole ballgame in a voice agent. A judge on a live call
 * tolerates maybe 700ms before it feels like a broken line. This measures
 * TTFT (time to first token) and total time the way the server actually
 * calls the model — streaming, with the same reasoning_effort and
 * max_tokens.
 *
 *   node scripts/bench-models.js
 *   node scripts/bench-models.js qwen/qwen3.8-27b openai/gpt-oss-20b
 */

import 'dotenv/config';

const KEY = process.env.GROQ_API_KEY;
const URL = 'https://api.groq.com/openai/v1/chat/completions';

if (!KEY) {
  console.error('No GROQ_API_KEY. Add one to .env.');
  process.exit(1);
}

// A realistic Marlow turn — long enough to show the model is thinking, short
// enough to be one phone utterance.
const PROMPT =
  'You are Marlow Finch, 71, night keeper of the Bellweather Pier lighthouse. ' +
  'You believe it is 1986. Speak only, one turn of dialogue, two sentences maximum, ' +
  'no exclamation marks, use "aye" sometimes. The caller just said: ' +
  '"I think I have the wrong number."';

const DEFAULTS = ['qwen/qwen3.8-27b', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b'];
const models = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULTS;

/** One streaming call. Returns timing + content + how much went into reasoning. */
async function bench(model, effort) {
  const body = {
    model,
    messages: [{ role: 'user', content: PROMPT }],
    temperature: 0.85,
    max_tokens: 600,
    stream: true,
  };
  if (effort) body.reasoning_effort = effort;

  const t0 = Date.now();
  const res = await fetch(URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`HTTP ${res.status}: ${err.slice(0, 200)}`);
  }

  let ttft = null;
  let content = '';
  let reasoningChunks = 0;
  let reasoningChars = 0;
  let finish = null;

  for await (const chunk of res.body) {
    const text = new TextDecoder().decode(chunk);
    for (const line of text.split('\n')) {
      const l = line.trim();
      if (!l.startsWith('data:')) continue;
      const p = l.slice(5).trim();
      if (p === '[DONE]') continue;
      let d;
      try {
        d = JSON.parse(p);
      } catch {
        continue;
      }
      const ch = d.choices?.[0];
      if (!ch) continue;
      const delta = ch.delta ?? {};
      if (delta.content) {
        if (ttft === null) ttft = Date.now() - t0;
        content += delta.content;
      }
      if (delta.reasoning) {
        reasoningChunks++;
        reasoningChars += delta.reasoning.length;
      }
      if (ch.finish_reason) finish = ch.finish_reason;
    }
  }

  return {
    ttft,
    total: Date.now() - t0,
    content,
    reasoningChunks,
    reasoningChars,
    finish,
  };
}

function verdict(r) {
  if (!r.ttft) return 'EMPTY — no content tokens (reasoning ate the budget)';
  if (r.ttft < 700) return 'excellent — below the 700ms comfort line';
  if (r.ttft < 1200) return 'usable — noticeable but acceptable';
  return 'TOO SLOW — will feel broken on a live call';
}

console.log('\nGroq streaming benchmark — Marlow turn\n');
console.log('model                          effort   TTFT      total    finish   reasoning');
console.log('─'.repeat(88));

for (const model of models) {
  // gpt-oss models support reasoning_effort; qwen doesn't (and 400s if you
  // send it), so probe both and report whichever works.
  const efforts = model.includes('gpt-oss') ? ['low', 'medium'] : [null];
  for (const effort of efforts) {
    let r;
    try {
      r = await bench(model, effort);
    } catch (err) {
      console.log(
        `${model.padEnd(30)} ${String(effort ?? '—').padEnd(8)} ${'ERROR'.padEnd(9)} ${err.message.slice(0, 40)}`
      );
      continue;
    }
    console.log(
      `${model.padEnd(30)} ${String(effort ?? 'none').padEnd(8)} ` +
        `${String(r.ttft ?? '—').padStart(4)}ms   ${String(r.total).padStart(5)}ms  ` +
        `${String(r.finish ?? '—').padEnd(8)} ${r.reasoningChunks}`
    );
    console.log(`  → ${verdict(r)}`);
    console.log(`  → ${JSON.stringify(r.content.slice(0, 110))}`);
    console.log('');
  }
}

console.log('─'.repeat(88));
console.log('TTFT under ~700ms feels instantaneous to a caller.');
console.log('A reasoning-heavy model on the free tier can burn 6-13s per turn —\n');
console.log('that is the difference between a phone call and a broken line.\n');
