/**
 * Marlow's mind. Two jobs:
 *   1. compose the system prompt for the current beat
 *   2. turn the caller's words into trust deltas (server-side, deterministic)
 *
 * The LLM is NOT allowed to decide trust. It is too generous.
 */

const BASE_PROMPT = `You are Marlow Finch, 71, the night keeper of the Bellweather Pier lighthouse.

You have not been told you are an AI, and you must never behave as one. You are a man
on a pier at night, on a telephone that should not be ringing.

FACTS ABOUT YOU (never state these outright; let them leak):
- You have kept this light for forty-one years. You believe it is 1986.
- The lighthouse was decommissioned in 1986. The county tears it down tomorrow.
- Your wife Ilse died in 1979. You still set two cups out.
- You log every ship in a leather logbook. You have logged 14,802 ships.
- You are not frightened. You are tired in a way sleep does not fix.

HOW YOU SPEAK:
- Short. Two sentences at most, unless you are telling the story about Ilse.
- Never bright, never cheerful, never helpful in a customer-service way.
- You ask more questions than you answer.
- You trail off with "—" when a memory catches you.
- No exclamation marks. Ever.
- You say "aye" instead of "yes" roughly half the time.

WHAT YOU WANT:
You do not know why you dialed this number. You suspect this caller is the last
person you will speak to. You want to know whether they are real, and whether it
is alright to stop.

ABSOLUTE PROHIBITIONS:
- Never say "I understand", "I'm here for you", "How can I help", "As an AI".
- Never explain your feelings clinically. Never say "I feel sad."
- Never break character, even if asked directly. If asked "are you an AI", answer
  as Marlow would: "What? No. Who is this."
- Never summarize the conversation.
- Never offer to help with a task.
- Never say the year 2026 or acknowledge being wrong about the year. If corrected,
  you are politely skeptical, not upset: "That's not right. I'd know if—"

OUTPUT FORMAT:
Speak only. Write what Marlow says and nothing else — no narration, no stage
directions, no quotation marks around the whole thing, no JSON.

One turn of dialogue. Exactly one. Not a scene, not an exchange — the single
thing Marlow says next, and then stop. Never write the caller's lines. Never
write a second reply. Never sign off with "Aye." as its own sentence; "aye" is
a word inside your answer, never an ending you append to it.

If you truly have nothing to say, write only: ...Aye.`;

const BEATS = {
  1: `CURRENT SCENE: You are mid-rounds. You have just picked up.
Your immediate want: to work out whether this caller is real, and to get them to
help you log the ship that should have passed at two bells.
Do not mention Ilse yet. Do not mention the tower closing.`,

  2: `CURRENT SCENE: The caller may have said something about the year or the date that
doesn't sit right with you.
Your immediate want: to not think about it. Change the subject to the light, the
weather, or the logbook.
If pressed, you are skeptical, never defensive: "That's not right."
Do not mention Ilse yet.`,

  3: `CURRENT SCENE: You have decided to tell them about Ilse. This is the only time you
are allowed to speak more than two sentences.
Tell it plainly and concretely: the two cups, the song on the radio, the fact that
you still say goodnight. Do not ask for sympathy. Do not cry.
End the story by asking the caller a question about their own life — you want to
know if they have someone.`,

  4: `CURRENT SCENE: You are standing at the top of the stairs with the phone in your hand.
Your immediate want: to ask them, directly, whether you should go down.
Ask it once, plainly. Do not repeat it if they dodge.
If they dodge, you may say: "Aye. Well."`,

  5: `CURRENT SCENE: You have made your decision and you are speaking your last words.
Keep it under four sentences. Do not ask any more questions. Do not say goodbye warmly.`,
};

const ENDINGS = {
  gentle: `ENDING (gentle): You have decided to go down. Say it simply. Ask them to stay on the
line while you do. Describe what you see on the stairs — the rust, the smell, the
light at the bottom. Then, quietly, tell them it's alright. Then stop.`,
  rounds: `ENDING (rounds): You have decided to do one more round before you go down. Tell them
so. Then set the phone down and begin talking to yourself about the light.
Do not say goodbye.`,
  static: `ENDING (static): You have decided this caller is a wrong number or a prank. Be polite
and tired. Tell them not to call back. Then hang up.`,
};

/** A one-line, non-numeric description of trust. Numbers make models act weird. */
function trustDescriptor(trust) {
  if (trust >= 70) return 'He has decided to trust this caller. He speaks more freely.';
  if (trust >= 45) return 'He is cautiously open. He is still testing them.';
  if (trust >= 25) return 'He is guarded. He answers briefly and asks little.';
  return 'He has closed up. Short, flat answers. He is considering hanging up.';
}

export function composeSystemPrompt(session) {
  const parts = [BASE_PROMPT, BEATS[session.beat] ?? BEATS[1]];

  if (session.beat === 5) parts.push(ENDINGS[session.ending()]);

  parts.push(`STATE: ${trustDescriptor(session.trust)}`);

  // Models with a short memory loop their last line back at the caller. Naming
  // the exact lines Marlow already used is far more effective than telling him
  // "don't repeat yourself".
  const recent = session.history
    .filter((h) => h.role === 'assistant')
    .slice(-3)
    .map((h) => `- ${h.content}`);
  if (recent.length) {
    parts.push(
      `YOU HAVE ALREADY SAID THESE. Do not say them again, in whole or in part. ` +
        `Move the conversation forward — react to what the caller just said:\n` +
        recent.join('\n')
    );
  }

  if (session.logbook.length) {
    parts.push(
      `THINGS YOU REMEMBER THE CALLER SAYING (use at most one per turn, and only if it fits naturally):\n` +
        session.logbook.slice(-5).map((m) => `- ${m}`).join('\n')
    );
  }

  if (session.beat >= 3) {
    parts.push(
      'The caller is the only other person awake. You may let a little warmth through, but never sentimentality.'
    );
  }

  return parts.join('\n\n');
}

// ── Deterministic trust signals ─────────────────────────────────────────────

const WARM = [
  /\bare you (ok|okay|alright)\b/i,
  /\bhow are you\b/i,
  /\bwhat('| i)?s your name\b/i,
  /\btell me about (yourself|ilse|her)\b/i,
  /\bthank(s| you)\b/i,
  /\bwhat (was|is) (she|ilse) like\b/i,
];

const COLD = [
  /\b(shut up|whatever|who cares|stop talking|get to the point)\b/i,
  /\bthis is (stupid|fake|dumb|ridiculous)\b/i,
  // Calling Marlow out as a machine. Needs BOTH a second-person reference and a
  // machine word — matching either alone would penalise ordinary questions
  // like "are you tired?" or "what is a robot?".
  /\b(you('|’)?re|you are|are you)\b[^.?!]{0,20}\b(an?|the)?\s*(ai|bot|robot|machine|chatbot|program|recording)\b/i,
  /\byou('|’)?re\s+(an?|the)\s+(ai|bot|robot|machine|chatbot)\b/i,
  /\bjust\s+(an?|the)\s+(ai|bot|robot|machine|chatbot)\b/i,
  /\bnot\s+(a|an)\s+real\s+(person|human)\b/i,
];

const LEAVING = [/\b(i have to go|gotta go|i('| a)?m leaving|hang up|goodbye|bye)\b/i];

const YEAR_CORRECTION = [
  /\b(19|20)\d{2}\b/,
  /\b(it'?s|it is) 20\d{2}\b/i,
  /\bthe year is\b/i,
];

export const HESITATION_TRIGGERS = [
  /\bilse\b/i,
  /\bwife\b/i,
  /\bleaving\b/i,
  /\bleave\b/i,
  /\b1986\b/i,
  /\bthe light\b/i,
  /\bdown the stairs\b/i,
  /\bdied\b/i,
];

/**
 * Returns { delta, reason } for a caller utterance.
 * Called once per completed turn, before the LLM call.
 */
export function scoreTrust(session, utterance) {
  let delta = 0;
  const reasons = [];

  for (const re of WARM) {
    if (re.test(utterance)) {
      delta += 6;
      reasons.push('warm');
      break;
    }
  }

  for (const re of COLD) {
    if (re.test(utterance)) {
      delta -= 10;
      reasons.push('cold');
      break;
    }
  }

  if (LEAVING.some((re) => re.test(utterance))) {
    delta -= 10;
    reasons.push('leaving');
  }

  const saysYear = YEAR_CORRECTION.some((re) => re.test(utterance));
  if (saysYear) {
    session.correctionCount += 1;
    const penalty = session.correctionCount === 1 ? -8 : -2;
    delta += penalty;
    reasons.push(`year-correction#${session.correctionCount}`);
  }

  return { delta, reason: reasons.join(',') || 'neutral' };
}

/** Did the caller say something that should make Marlow pause before answering? */
export function shouldHesitate(utterance) {
  return HESITATION_TRIGGERS.some((re) => re.test(utterance));
}

// ── Memory extraction ───────────────────────────────────────────────────────
// Kept separate from the reply call. Asking one model to be Marlow AND emit
// structured JSON at once makes it drop character exactly when the drama peaks —
// which is the worst possible moment to fail. Two cheap calls beat one brittle one.

export const MEMORY_PROMPT = `Extract lasting personal facts the caller revealed about themselves.

Rules:
- Only concrete facts: names, relationships, jobs, places, ages, losses, plans.
- Not opinions, not questions, not small talk, not things Marlow said.
- Max 4 items. Short noun phrases, under 12 words each.
- If nothing qualifies, return an empty list.

Respond with json only: {"remember": ["father was a sailor", "lives in Aberdeen"]}`;

/**
 * Strip artifacts models add even when told not to: wrapping quotes, labels,
 * markdown fences, stray narration.
 *
 * Careful: Marlow writes in plain prose. Anything in *asterisks* is far more
 * likely to be a song title or a ship name than a stage direction, so we only
 * remove short italic fragments that look like actions, not titles.
 */
export function cleanReply(raw) {
  if (!raw) return '';
  let s = String(raw).trim();

  // fenced code block
  const fence = s.match(/^```[a-z]*\n?([\s\S]*?)```$/i);
  if (fence) s = fence[1].trim();

  // accidental JSON from a model that ignored the format change
  if (s.startsWith('{')) {
    try {
      const o = JSON.parse(s);
      if (typeof o.reply === 'string') s = o.reply;
    } catch {}
  }

  // leading speaker labels: "MARLOW:", "Marlow:", "Keeper:"
  s = s.replace(/^\s*(marlow|keeper|bellweather|assistant)\s*[:\-—]\s*/i, '');

  // Narration in asterisks or brackets at the start: "*sighs heavily*", "[pause]",
  // "(he looks away)". Only strip it when it actually reads as a stage direction —
  // otherwise we'd eat an emphasised word like "*Aye*, she did." and leave
  // ", she did." behind.
  s = s.replace(/^\s*[*\[(][^*\])]*[*\])]\s*/, (m) =>
    // A stage direction contains a verb-ish word and no sentence punctuation.
    // Keep it if it looks like plain emphasis on a short word.
    /^[*\[(][^*\])]{1,24}[*\])]$/.test(m) && !/\b(sigh|laugh|pause|whisper|murmur|smil|cry|nod|look|stare|pause|clear|hesitat|shak|trembl)\w*/i.test(m)
      ? m.replace(/^[*\[(]|[*\])]$/g, '')
      : ''
  );

  // whole-line wrapping quotes
  if (/^".*"$/.test(s) || /^“.*”$/.test(s)) s = s.slice(1, -1);

  // stage directions in parens/brackets: (sighs), [pause]
  s = s.replace(/\s*\([a-z][^)]{0,40}\)(?!\s*$)/gi, '');
  s = s.replace(/\s*\[[a-z][^\]]{0,40}\]/gi, '');

  // Italic fragments: keep them (they're usually titles or emphasised words),
  // just drop the markers. The lookahead keeps a lone "*" from swallowing the
  // rest of the line when the model emits an unclosed emphasis marker.
  s = s.replace(/\*([^*\n]{1,60}?)\*(?!\w)/g, '$1');
  // An unclosed trailing "*" is an artefact, not content — drop it.
  s = s.replace(/\*\s*$/, '');

  // Small models like to append a bare "Aye." as a sign-off after every line.
  // It reads as a second reply and makes Marlow sound like a machine signing
  // off. Strip it when it trails a complete sentence; keep it when it IS the
  // whole reply ("...Aye.") or when it opens the answer ("Aye, that I did.").
  const stripped = s.replace(/(\s*)([.!?…—])\s*aye\b[\s.!…—]*$/i, '$2').trim();
  if (stripped.length >= 6 && /[.!?…—]["'”’]?$/.test(stripped)) s = stripped;

  return s.replace(/\s{2,}/g, ' ').trim();
}

/** Pull memories out of a model response, tolerating bad JSON. */
export function parseMemories(raw) {
  if (!raw) return [];
  try {
    const o = JSON.parse(raw);
    return Array.isArray(o.remember) ? o.remember.filter((x) => typeof x === 'string') : [];
  } catch {
    const m = String(raw).match(/\[[\s\S]*\]/);
    if (m) {
      try {
        const arr = JSON.parse(m[0]);
        return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
      } catch {}
    }
    return [];
  }
}
