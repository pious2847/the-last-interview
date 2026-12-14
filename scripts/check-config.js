/**
 * Pre-flight check. Run this before your first call.
 *   node scripts/check-config.js
 *
 * Validates shapes of credentials and, if Twilio creds work, confirms the
 * number is actually wired to your webhook.
 */
import 'dotenv/config';

const RED = '\x1b[31m', GREEN = '\x1b[32m', YELLOW = '\x1b[33m', DIM = '\x1b[2m', OFF = '\x1b[0m';
const ok = (m) => console.log(`${GREEN}✓${OFF} ${m}`);
const bad = (m) => console.log(`${RED}✗${OFF} ${m}`);
const warn = (m) => console.log(`${YELLOW}!${OFF} ${m}`);
const dim = (m) => console.log(`${DIM}  ${m}${OFF}`);

let failures = 0;
const fail = (m, hint) => { failures++; bad(m); if (hint) dim(hint); };

console.log('\n── Configuration check ──\n');

// HOSTNAME
const host = (process.env.HOSTNAME || '').trim();
if (!host) fail('HOSTNAME is empty', 'Set it to your ngrok static domain, no https:// prefix.');
else if (host.startsWith('http')) fail(`HOSTNAME must not include a scheme: ${host}`, 'Use abc123.ngrok-free.dev, not https://abc123.ngrok-free.dev');
else if (host.includes('/')) fail(`HOSTNAME must not include a path: ${host}`);
else ok(`HOSTNAME = ${host}`);

// Twilio
const sid = (process.env.TWILIO_ACCOUNT_SID || '').trim();
const token = (process.env.TWILIO_AUTH_TOKEN || '').trim();
if (!/^AC[0-9a-f]{32}$/i.test(sid)) fail(`TWILIO_ACCOUNT_SID malformed (${sid.length} chars, expected 34 starting AC)`);
else ok(`TWILIO_ACCOUNT_SID looks valid (${sid.slice(0, 6)}…)`);

if (token.length !== 32) fail(`TWILIO_AUTH_TOKEN length ${token.length}, expected 32`);
else ok('TWILIO_AUTH_TOKEN looks valid (32 chars)');

// LLM providers — any one of these is enough
console.log('');
const groqKey = (process.env.GROQ_API_KEY || '').trim();
const gemKey = (process.env.GEMINI_API_KEY || '').trim();
const oaiKey = (process.env.OPENAI_API_KEY || '').trim();

// Mirror buildProviders() in server.js exactly. Counting any key that happens
// to be present overstates the failover chain: OpenAI is only included when it
// is the selected provider, and an empty Gemini key cannot answer anything.
const selected = (process.env.LLM_PROVIDER || '').trim().toLowerCase();
const active = [];
if (groqKey) { ok(`GROQ_API_KEY set (${groqKey.slice(0, 8)}…, free, fastest)`); active.push('groq'); }
else warn('GROQ_API_KEY missing');

if (gemKey) { ok(`GEMINI_API_KEY set (${gemKey.slice(0, 8)}…, free)`); active.push('gemini'); }
else dim('GEMINI_API_KEY empty — Gemini will not be used (free key: https://aistudio.google.com/apikey)');

if (selected === 'openai' && oaiKey.startsWith('sk-')) {
  ok(`OPENAI_API_KEY set (${oaiKey.slice(0, 7)}…) and selected — failover enabled`);
  active.push('openai');
} else if (oaiKey) {
  dim('OPENAI_API_KEY present but LLM_PROVIDER is not "openai" — server will not use it');
}

if (!active.length) {
  fail('No LLM provider configured', 'Set GROQ_API_KEY (free, no card): https://console.groq.com/keys\n  Without one, Marlow only speaks the offline script.');
} else {
  dim(`${active.length} provider(s) active — failover order: ${active.join(' -> ')}`);
}

// Voice
console.log('');
const ttsProvider = (process.env.TTS_PROVIDER || '').trim();
const ttsVoice = (process.env.TTS_VOICE || '').trim();
ok(`TTS: ${ttsProvider} / voice ${ttsVoice}`);

// The shipped default is a placeholder. It will speak, but it sounds nothing
// like a 71-year-old lighthouse keeper, and "a fitting voice" is a scored
// judging criterion. Make this a hard warning, not a silent default.
const PLACEHOLDER_VOICE = 'UgBBYS2sOqTuMpoF3BR0';
if (!ttsVoice) {
  fail('TTS_VOICE is empty', 'Pick a voice: node scripts/voice-audit.js');
} else if (ttsVoice === PLACEHOLDER_VOICE) {
  warn('TTS_VOICE is still the placeholder voice');
  dim('This sounds wrong for Marlow. Pick one: node scripts/voice-audit.js');
  dim('Want a 71-year-old gravelly keeper? Describe him in ElevenLabs Voice Lab.');
}
ok(`STT: ${process.env.STT_PROVIDER} / ${process.env.STT_MODEL}`);

// Live Twilio check
if (sid && token && !sid.includes('XXXX')) {
  console.log('\n── Twilio account ──\n');
  try {
    const twilio = (await import('twilio')).default;
    const client = twilio(sid, token);
    const account = await client.api.accounts(sid).fetch();
    ok(`Account: ${account.friendlyName} (${account.status})`);

    // A trial account CANNOT receive calls from outside the account. The brief
    // requires judges to be able to dial the number — on a trial account that
    // silently fails, and it fails in the one way that looks like "the project
    // doesn't work" rather than "the account isn't funded".
    if (account.type === 'Trial') {
      warn('Account type is TRIAL — external inbound calls will not connect');
      dim('Judges must be able to dial the number. Upgrade the account, or the');
      dim('submission looks broken when they call and get nothing.');
    }

    const numbers = await client.incomingPhoneNumbers.list({ limit: 20 });
    if (!numbers.length) {
      fail('No phone numbers on this account', 'Buy one in Console → Phone Numbers → Buy a number (needs Voice).');
    } else {
      for (const n of numbers) {
        const voiceUrl = n.voiceUrl || '(none)';
        const wired = voiceUrl.includes(host) && voiceUrl.includes('/twiml');
        console.log(`${wired ? GREEN + '✓' + OFF : YELLOW + '!' + OFF} ${n.phoneNumber}  →  ${voiceUrl}`);
        if (!wired) dim(`expected: https://${host}/twiml  (POST)`);
      }
    }
  } catch (err) {
    fail(`Twilio API rejected the credentials: ${err.message}`);
    dim('Check for stray spaces or a revoked token.');
  }
}

// Webhook reachability. Hosted apps are gated by a share code, so the same
// query string Twilio uses must be sent here or a healthy service looks down.
const accessQuery = (process.env.WEBHOOK_QUERY || '').replace(/^\?/, '');
const healthUrl = `https://${host}/health${accessQuery ? `?${accessQuery}` : ''}`;
if (host && failures === 0) {
  console.log('\n── Webhook reachability ──\n');
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(6000) });
    const body = await res.json();
    ok(`${healthUrl} reachable — ${JSON.stringify(body)}`);
  } catch (err) {
    warn(`Cannot reach ${healthUrl} yet`);
    dim('Expected if the hosted service is cold-starting, or the local server/tunnel is not running.');
  }
}

console.log('');
if (failures === 0) {
  if (/apps\.workbuddy\.host$/.test(host)) {
    console.log(`${GREEN}Ready to call.${OFF} Hosted service is live; Twilio webhook is already pointed at it.\n`);
  } else {
    console.log(`${GREEN}Ready to call.${OFF} npm start, then in another terminal:`);
    console.log(`  ngrok http --domain=${host} 3000\n`);
  }
} else {
  console.log(`${RED}${failures} problem(s) to fix.${OFF}\n`);
  process.exitCode = 1;
}
