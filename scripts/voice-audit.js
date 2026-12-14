#!/usr/bin/env node
/**
 * Voice audition helper for The Last Interview.
 *
 * Marlow needs a specific voice: male, 60s/70s, gravelly, unhurried, tired
 * rather than warm. Picking one blind from a dropdown wastes an evening — this
 * script fetches the ElevenLabs voice library, filters it down to the handful
 * that could plausibly work, and prints a sample line for each so you can
 * audition by ear.
 *
 *   node scripts/voice-audit.js              # list candidates
 *   node scripts/voice-audit.js <voice_id>   # show one voice's details
 *
 * Requires ELEVENLABS_API_KEY in .env. ElevenLabs' free tier includes the
 * default voice library, so this works without a paid plan.
 */

import 'dotenv/config';

const API_KEY = process.env.ELEVENLABS_API_KEY;
const BASE = 'https://api.elevenlabs.io/v1';

// ElevenLabs' default library. `voice_type` is 'voice' for TTS voices;
// 'premade' covers the whole catalogue including community clones.
const VOICES_URL = `${BASE}/voices`;

/** Labels for what Marlow actually needs. */
const WANT = {
  age: 'older male, 60s-70s',
  texture: 'gravelly, low, raspy or weathered',
  pacing: 'slow, unhurried, never bright',
  avoid: 'young, cheerful, chipper, fast, high-pitched',
};

/**
 * Voice names that are almost always a bad fit — youthful, chipper, or
 * clearly announcer-ish. This is a heuristic filter to save listening time,
 * not a quality judgement; the sample lines are what actually decide it.
 */
const NAME_BLOCKLIST = [
  'young', 'boy', 'girl', 'kid', 'child', 'teen', 'teenager',
  'chipper', 'bright', 'cheerful', 'upbeat', 'energetic', 'excited',
  'sporty', 'news', 'anchor', 'presenter', 'ads', 'commercial',
  'assistant', 'agent', 'service', 'narrator', 'storyteller',
];

const NAME_HINTS = [
  'old', 'elder', 'elderly', 'aged', 'ancient', 'senior', 'veteran',
  'gravel', 'rasp', 'sandpaper', 'weathered', 'rough', 'hoarse',
  'deep', 'bass', 'low', 'croak', 'gruff', 'gravelly',
];

/** The exact lines Marlow says. Audition on his words, not on a demo sentence. */
const SAMPLE_LINES = [
  'Bellweather Light. Marlow speaking.',
  "I kept this light forty-one years. It was never the light that failed. It was the county that stopped paying for it.",
  'Do you have someone? ...Sorry. None of my business.',
];

function scoreVoice(v) {
  const name = (v.name ?? '').toLowerCase();
  const desc = (v.description ?? '').toLowerCase();
  const tags = `${name} ${desc} ${(v.labels ?? {}).gender ?? ''} ${(v.labels ?? {}).accent ?? ''} ${(v.labels ?? {}).age ?? ''} ${(v.labels ?? {}).use_case ?? ''}`.toLowerCase();

  let score = 0;
  const reasons = [];

  if (v.labels?.gender === 'male') {
    score += 3;
    reasons.push('male');
  } else if (v.labels?.gender === 'female') {
    score -= 5;
    reasons.push('female(-5)');
  }

  // ElevenLabs exposes an age label for some voices.
  const ageLabel = (v.labels?.age ?? '').toLowerCase();
  if (ageLabel.includes('old') || ageLabel.includes('elderly')) {
    score += 4;
    reasons.push('age:old');
  }

  for (const h of NAME_HINTS) {
    if (name.includes(h)) {
      score += 2;
      reasons.push(`name:${h}`);
    }
  }

  for (const b of NAME_BLOCKLIST) {
    if (name.includes(b)) {
      score -= 4;
      reasons.push(`name:${b}(-4)`);
    }
  }

  if (desc.includes('deep') || desc.includes('gravel') || desc.includes('rasp') || desc.includes('old')) {
    score += 1;
  }

  return { score, reasons };
}

async function fetchVoices() {
  const res = await fetch(VOICES_URL, {
    headers: { 'xi-api-key': API_KEY, accept: 'application/json' },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`ElevenLabs /voices returned ${res.status}\n${body.slice(0, 400)}`);
  }
  const json = await res.json();
  return json.voices ?? [];
}

async function preview(voiceId) {
  const res = await fetch(`${BASE}/text-to-speech/${voiceId}`, {
    method: 'POST',
    headers: {
      'xi-api-key': API_KEY,
      accept: 'audio/mpeg',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      text: SAMPLE_LINES[0],
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.42, similarity_boost: 0.78, style: 0.15 },
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`TTS preview failed ${res.status}\n${body.slice(0, 300)}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  if (!API_KEY) {
    console.error(
      'No ELEVENLABS_API_KEY found.\n' +
      'Add one to .env: https://elevenlabs.io/app/settings/api-keys\n' +
      '(The free tier includes the default voice library.)'
    );
    process.exit(1);
  }

  const arg = process.argv[2];

  if (arg) {
    // Show one voice in detail, and write a sample to disk for listening.
    const voices = await fetchVoices();
    const v = voices.find((x) => x.voice_id === arg);
    if (!v) {
      console.error(`No voice with id ${arg}.`);
      console.error('Run without arguments to list candidates.');
      process.exit(1);
    }
    console.log('id    :', v.voice_id);
    console.log('name  :', v.name);
    console.log('gender:', v.labels?.gender ?? '—', '| accent:', v.labels?.accent ?? '—');
    console.log('age   :', v.labels?.age ?? '—', '| use:', v.labels?.use_case ?? '—');
    console.log('desc  :', v.description ?? '—');
    const buf = await preview(arg);
    const fs = await import('node:fs');
    const out = 'voice-preview.mp3';
    fs.writeFileSync(out, buf);
    console.log(`\nWrote ${out} — listen, then set TTS_VOICE=${arg} in .env`);
    console.log('\nFull audition set:');
    for (const line of SAMPLE_LINES) console.log(`  "${line}"`);
    return;
  }

  const voices = await fetchVoices();
  console.log(`Fetched ${voices.length} voices from ElevenLabs.\n`);
  console.log('What Marlow needs:');
  console.log(`  age     : ${WANT.age}`);
  console.log(`  texture : ${WANT.texture}`);
  console.log(`  pacing  : ${WANT.pacing}`);
  console.log(`  avoid   : ${WANT.avoid}\n`);

  const ranked = voices
    .map((v) => ({ v, ...scoreVoice(v) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!ranked.length) {
    console.log('No strong candidates matched. Showing male voices with the highest label match instead:\n');
    voices
      .filter((v) => v.labels?.gender === 'male')
      .slice(0, 15)
      .forEach((v) => console.log(`  ${v.voice_id}  ${v.name}`));
    return;
  }

  console.log('Top candidates (audition with: node scripts/voice-audit.js <voice_id>):\n');
  for (const r of ranked.slice(0, 12)) {
    const v = r.v;
    console.log(`  ${String(r.score).padStart(2)}  ${v.voice_id}`);
    console.log(`      ${v.name}${v.labels?.accent ? `  (${v.labels.accent})` : ''}`);
    console.log(`      reasons: ${r.reasons.join(', ') || '—'}`);
    if (v.description) console.log(`      ${String(v.description).slice(0, 110)}`);
    console.log('');
  }

  console.log('Remember: the name is a hint, not a verdict. Audition on Marlow\'s actual lines.');
  console.log('If the library has nothing right, the free tier includes voice design —');
  console.log('elevenlabs.io/app/voice-lab  →  describe a 71-year-old gravelly lighthouse keeper.');
}

main().catch((err) => {
  console.error('voice-audit failed:', err.message);
  process.exit(1);
});
