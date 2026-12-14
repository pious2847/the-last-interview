/**
 * Simulates a Conversation Relay session so you can test the state machine
 * without burning a phone call.
 *
 *   node scripts/wstest.mjs                      # against localhost
 *   WS_URL=wss://your-domain/ws node scripts/wstest.mjs
 *
 * Add --script=hostile to test the low-trust path.
 */
import WebSocket from 'ws';

const URL = process.env.WS_URL || 'ws://localhost:3000/ws';
const mode = (process.argv.find((a) => a.startsWith('--script=')) || '').split('=')[1] || 'gentle';

const SCRIPTS = {
  // Twelve lines, not eight. The beat machine needs 12 caller turns to reach
  // beat 5 (3+3+4+2), and a script that stops at 8 never reaches an ending —
  // so the harness reported "beat 3/5" even when the server was fine.
  gentle: [
    'Uh, hello? Who is this?',
    'I think I have the wrong number. Sorry.',
    'Are you okay? It sounds cold out there.',
    'What is your name?',
    'My father was a sailor. He died when I was young.',
    'Tell me about Ilse.',
    'I have someone waiting for me at home.',
    'You should go down the stairs.',
    'Why are you still up in the tower?',
    'What happens when the light goes out?',
    'Is there anything you want me to tell her?',
    'Goodnight, Marlow.',
  ],
  hostile: [
    'Who is this? Stop wasting my time.',
    "It's 2026, you know. You're a bot.",
    'Just get to the point.',
    'Whatever. This is stupid.',
    'I have to go.',
    'Stop talking and answer me.',
    'This is fake. You are a recording.',
    'Shut up and let me think.',
    'Who cares what the light does.',
    'You are just a machine.',
    'Enough. Get to the point.',
    'Goodbye.',
  ],
};

const utterances = SCRIPTS[mode] ?? SCRIPTS.gentle;
const ws = new WebSocket(URL);
let i = 0;
let pending = false;

ws.on('open', () => {
  ws.send(JSON.stringify({
    type: 'setup', sessionId: 'VX' + Date.now(), callSid: 'CAtest',
    from: '+15550001111', to: '+15550002222', customParameters: {},
  }));
  setTimeout(next, 400);
});

function next() {
  if (i >= utterances.length) return finish();
  const text = utterances[i++];
  console.log(`\n\x1b[36mCALLER >\x1b[0m ${text}`);
  pending = true;
  ws.send(JSON.stringify({ type: 'prompt', voicePrompt: text, last: true }));
  // wait for last:true token, then a beat, before the next line
}

ws.on('message', (d) => {
  const m = JSON.parse(d.toString());
  if (m.type === 'text' && m.token) {
    console.log(`\x1b[33mMARLOW <\x1b[0m ${m.token}`);
  }
  if (m.type === 'text' && m.last === true) {
    pending = false;
    setTimeout(next, 250);
  }
  if (m.type === 'end') {
    console.log(`\n\x1b[35m[END]\x1b[0m ${m.handoffData}`);
    setTimeout(finish, 400);
  }
  if (m.type === 'error') console.log('\x1b[31m[ERROR]\x1b[0m', m.description);
});

ws.on('error', (e) => {
  console.error('\x1b[31mws error:/x1b[0m', e.message);
  process.exit(1);
});

let done = false;
async function finish() {
  if (done) return;
  done = true;
  const httpUrl = URL.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:').replace(/\/ws$/, '/debug.json');
  try {
    const s = await (await fetch(httpUrl)).json();
    console.log('\n── final state ──');
    console.log(`  trust   : ${s.trust}`);
    console.log(`  beat    : ${s.beat} / 5`);
    console.log(`  ending  : ${s.ending}`);
    console.log(`  logbook : ${s.logbook.length ? s.logbook.join(' · ') : '(empty)'}`);
  } catch {}
  ws.close();
  process.exit(0);
}

// Hard ceiling on the whole simulation. 12 turns × (hesitation + model + TTS
// pacing) can legitimately run past a minute, so don't make this tight — a
// premature finish() looks exactly like a server bug.
setTimeout(finish, 300_000);
