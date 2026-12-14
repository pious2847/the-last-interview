/**
 * Tests every configured LLM provider in failover order.
 *   node scripts/test-llm.js
 *
 * Prints latency — the number that actually matters for a voice agent.
 * Anything over ~900ms will feel sluggish on a phone call.
 */
import 'dotenv/config';
import OpenAI from 'openai';

const probes = [];

const groq = (process.env.GROQ_API_KEY || '').trim();
if (groq) {
  probes.push({
    name: 'groq',
    model: process.env.LLM_MODEL || 'llama-3.3-70b-versatile',
    client: new OpenAI({ apiKey: groq, baseURL: 'https://api.groq.com/openai/v1' }),
  });
}

const gem = (process.env.GEMINI_API_KEY || '').trim();
if (gem) {
  probes.push({
    name: 'gemini',
    model: 'gemini-2.5-flash',
    client: new OpenAI({
      apiKey: gem,
      baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    }),
  });
}

const oai = (process.env.OPENAI_API_KEY || '').trim();
if (oai && oai.startsWith('sk-')) {
  probes.push({
    name: 'openai',
    model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    client: new OpenAI({ apiKey: oai }),
  });
}

if (!probes.length) {
  console.log('No providers configured. Set GROQ_API_KEY in .env (free: https://console.groq.com/keys)');
  process.exit(1);
}

const SYS = `You are Marlow Finch, 71, night keeper of the Bellweather Pier lighthouse.
Short answers. Two sentences maximum. No exclamation marks. You believe it is 1986.
Respond with JSON only: {"reply": "...", "remember": []}`;

const USER = "Uh — hello? Is this the lighthouse?";

console.log('\n── Provider test (latency matters more than quality here) ──\n');

for (const p of probes) {
  const t0 = Date.now();
  try {
    const r = await p.client.chat.completions.create({
      model: p.model,
      messages: [
        { role: 'system', content: SYS },
        { role: 'user', content: USER },
      ],
      temperature: 0.85,
      max_tokens: 120,
      response_format: { type: 'json_object' },
    });
    const ms = Date.now() - t0;
    const raw = r.choices?.[0]?.message?.content ?? '';
    let reply = raw;
    try {
      reply = JSON.parse(raw).reply;
    } catch {}
    const flag = ms < 700 ? '\x1b[32m●fast\x1b[0m' : ms < 1200 ? '\x1b[33m●ok\x1b[0m' : '\x1b[31m●slow\x1b[0m';
    console.log(`${flag}  ${p.name}/${p.model}  ${ms}ms`);
    console.log(`       → ${String(reply).replace(/\s+/g, ' ').trim()}\n`);
  } catch (err) {
    console.log(`\x1b[31m✗\x1b[0m  ${p.name}/${p.model}  FAILED: ${err.status ?? ''} ${String(err.message).slice(0, 110)}\n`);
  }
}

console.log('Under 700ms = great. Under 1200ms = usable. Over = the caller will feel it.\n');
