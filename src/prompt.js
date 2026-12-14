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
  //
  // The window is 6, not 3: with only 3, a question Marlow asked two turns ago
  // slips back in and he asks it again verbatim, which reads as a broken
  // recording rather than a person circling back.
  const recent = session.history
    .filter((h) => h.role === 'assistant')
    .slice(-6)
    .map((h) => `- ${h.content}`);
  if (recent.length) {
    parts.push(
      `YOU HAVE ALREADY SAID THESE. Do not say them again, in whole or in part. ` +
        `In particular, do not ask a question you have already asked, and do not ` +
        `reuse a phrase you have already used. Move the conversation forward — ` +
        `react to what the caller just said:\n` +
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

  // The inline memory rule rides along with every turn. It costs a handful of
  // tokens but saves an entire LLM request per turn, which on a 7-RPM tier is
  // the difference between a call that works and a call that stalls.
  parts.push(MEMORY_INLINE_RULE.trim());

  // A one-shot correction from the server. Set when the repetition guard had
  // to accept a repeated line to avoid silence; cleared here so it never
  // outlives the turn it was meant for.
  if (session.nudge) {
    parts.push(`CORRECTION: ${session.nudge}`);
    session.nudge = '';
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
// Groq's free tier allows 7 requests/minute. An 8-turn call needs one request
// per turn just for the reply, so there is no budget left for a second call
// per turn to pull memories out.
//
// Instead, the reply call emits the memories inline, after the spoken line:
//
//   "I still set two cups out. [[m:father was a sailor]]"
//
// The spoken part is everything before the marker; the tagged part is stripped
// before it reaches TTS. If the model drops the marker, we lose a memory but
// the call is unaffected. That ordering matters: the reply comes first, so a
// model that breaks format still delivers the line the caller is waiting for.
//
// The old approach — a separate extraction call — cost a second request per
// turn and made long calls impossible on the free tier.

export const MEMORY_MARKER = /\[\[m:([^\]]*)\]\]/;

/** Strip inline memory tags from a reply and return the memories alongside. */
export function splitMemories(raw) {
  if (!raw) return { text: '', memories: [] };
  const memories = [];
  // Global, not single: a model that emits two tags in one reply would
  // otherwise leave the second one in the text and Marlow would read it out.
  const text = String(raw).replace(/\[\[m:([^\]]*)\]\]/g, (_, m) => {
    const clean = String(m).trim();
    if (clean) memories.push(clean);
    return '';
  });
  // Any other bracketed marker the model invented, e.g. "[[memory: ...]]".
  return {
    text: text
      .replace(/\[\[[^\]]{0,120}\]\]/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim(),
    memories,
  };
}

/**
 * The instruction that rides along with the system prompt. Kept short — every
 * token in the prompt is latency and tokens against the rate limit.
 *
 * The first version of this rule made Marlow answer the caller with a memory
 * that wasn't his: the caller said "my father was a sailor", and Marlow
 * replied "I love Ilse. I still set two cups out..." — a memory line spoken
 * out of turn. The rule now states the tag is bookkeeping, not dialogue, and
 * that it goes on its own line after the spoken answer.
 */
export const MEMORY_INLINE_RULE = `

MEMORY (optional, silent bookkeeping — NOT dialogue): If the caller just
revealed a lasting fact about THEMSELVES — their name, a job, a place, a
person, a loss — record it for later by adding a tag on its own line AFTER
your spoken reply:

Caller: "my father was a sailor"
You: "Two cups out, still, every night."
[[m:caller's father was a sailor]]

Rules for the tag:
- It is never spoken. It is not part of your answer.
- It records what the CALLER said, never what Marlow said.
- Only for facts about the caller. Not opinions, not small talk.
- At most one tag per turn. Omit it entirely if nothing qualifies.`;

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

  // A stream that ends mid-thought often leaves a bare em-dash on the tail.
  // It was deliberately not treated as a sentence boundary while streaming
  // (a lone dash to TTS is silence), so strip it here instead — otherwise it
  // ends up in the logged line and in the caller's transcript.
  s = s.replace(/[\s—–]+$/, '');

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

// ── Offline script ──────────────────────────────────────────────────────────
//
// When the model is unreachable — daily quota gone, provider down, no key at
// all — the call must still be a call. These lines are hand-written for each
// beat and ending, spoken in order, with no LLM behind them.
//
// The point is not to fake intelligence. It is that "...Aye." twelve times in a
// row is a system message wearing a costume, while three or four lines of
// Marlow's own voice keep the fiction intact long enough for the ending to
// land. On a 100-request daily free tier this path is not hypothetical.
const OFFLINE = {
  1: [
    'Aye. The line is poor tonight, but I hear you.',
    'You are calling the Bellweather light.',
    'I have been keeping it since eighty-six.',
    'Did you see a ship pass? It should have logged at two bells.',
  ],
  2: {
    // Beat 2 has two faces. If the caller has been kind, Marlow is just
    // talking about the weather; if they've been cold, he pushes back on the
    // date. Serving the wrong one makes him sound like he misheard.
    warm: [
      "Aye. It's the wind that carries.",
      'The light is all that matters. It turns every thirty seconds.',
      'You hear the gears? That is the only sound out here.',
      'I have the logbook open in front of me. Two bells, it says.',
    ],
    cold: [
      'No. I do not think so.',
      'The date is the date. I have the logbook open in front of me.',
      'The light is all that matters. It turns every thirty seconds.',
      'You hear the gears? That is the only sound out here.',
    ],
  },
  3: [
    'Two cups, still. Every night. One for me, one for her.',
    'Ilse. She hummed while she washed the logbook covers.',
    'I say goodnight to the empty chair and then I go back up.',
    'Do you have someone waiting for you at home?',
  ],
  4: [
    'I am at the top of the stairs now.',
    'The phone is in my hand.',
    'Should I go down?',
  ],
  5: {
    gentle: [
      'Alright. I am going down.',
      'Stay on the line while I do.',
      'The stairs are rusted. I can smell the salt from here.',
      'It is alright.',
    ],
    rounds: [
      'One more round first. That is all.',
      'The lamp needs trimming. It always needs trimming.',
      'I will set the phone down now.',
    ],
    static: [
      'I think you have the wrong number.',
      'Do not call back.',
      'Goodnight.',
    ],
  },
};

/**
 * Cheap, deterministic listener for the no-LLM path.
 *
 * The original offline script advanced one line per beat no matter what the
 * caller said. That kept the call alive but it sounded like a recording — and
 * it is exactly what a judge hears when the free-tier quota runs out. These
 * intent rules are not clever, but they make Marlow answer the *question*
 * ("Who are you?" -> an introduction, not a line about a ship) and let him
 * write down facts the caller volunteers.
 */
const OFFLINE_INTENTS = [
  {
    // Narrow on purpose: an earlier version let any "what ... are you ..."
    // through, so "what are you doing right now?" got an introduction.
    test: /\b(who am i (?:speaking|talking)|who (?:is|'s) (?:this|that)|who are you|what(?:'s| is) your name|your name)\b/i,
    lines: [
      'Marlow. I keep the light at Bellweather Pier.',
      'Marlow Finch. Night keeper, though the county may disagree.',
      'You are speaking to the keeper. That is all you need to know.',
    ],
  },
  {
    test: /\b(can|could) you hear me|you can hear me|can you understand me|is this line (?:ok|okay|clear)\b/i,
    lines: [
      'Aye. Loud as a bell in the fog. Go on.',
      'I hear you plain enough. The line is kind tonight.',
      'Aye, I hear you. It is the wind that carries.',
    ],
  },
  {
    // The caller insisting on a modern year is a story beat, not a question —
    // Marlow should get uneasy rather than repeat his date like a recording.
    test: /\b(you know|no,|actually|right\?)\b[^.?!]{0,32}\b(20\d\d|year)\b|\b(20\d\d)\b[^.?!]{0,24}\b(right|correct|year)\b/i,
    lines: [
      'You say a strange year. My logbook does not lie, and neither do I.',
      'I have heard that one before. The calendar on the wall says otherwise.',
      'Nineteen eighty-six. Do not trouble yourself with other years.',
    ],
  },
  {
    test: /\b(current year|what year|what('| i)?s the year|20\d\d|1986)\b/i,
    lines: [
      'It is nineteen eighty-six. The logbook says so.',
      'Nineteen eighty-six, aye. Why do you ask?',
      'The date is the date. It is in the logbook, in my hand.',
    ],
  },
  {
    test: /\b(where are you|where do you|from where)\b/i,
    lines: [
      'Bellweather Pier. The light house at the end of it.',
      'Out past the harbour, where the fog comes in thick.',
      'The Bellweather light. You cannot miss it, if it were still lit.',
    ],
  },
  {
    test: /\b(cold|wind|weather|fog|rain|storm)\b/i,
    lines: [
      "Aye. It's the wind that carries. Cold tonight, even for this time of year.",
      'There is a fog coming in from the water. You can hear it in the line.',
      'Cold enough to freeze the salt on the rails. I still make my rounds.',
    ],
  },
  {
    test: /\b(ship|boat|board|sail|harbour|harbor)\b/i,
    lines: [
      'A ship should have logged at two bells. I never saw it pass.',
      'There have been no ships for a long while. I still log them.',
      'Which ship? Tell me the name and I will look in the logbook.',
    ],
  },
  {
    test: /\b(tell her|tell ilse|anything you want me to tell|message for her)\b/i,
    lines: [
      'Tell her the lamp was tended. Tell her I did not let it go out.',
      'Nothing grand. Just that I kept the light as long as I could.',
      'Tell her there were always two cups.',
    ],
  },
  {
    test: /\bmy (father|mother|wife|husband|son|daughter|brother|sister)\b[^.?!]{0,60}\b(died|was|is|lost|gone)\b|\b(passed away|died when i)\b/i,
    lines: [
      'Aye. That is a hard thing to carry. Tell me their name, if you want it in the logbook.',
      'I know something of that. The years do not make it lighter.',
      'Say it again, slower. I will write it down.',
    ],
  },
  {
    test: /\b(ilse|wife|his? wife|your wife|she|her)\b/i,
    lines: [
      'Ilse. She hummed while she washed the logbook covers.',
      'Two cups, still. Every night. One for me, one for her.',
      'She liked the sound of the gears. Said it meant I was still here.',
    ],
  },
  {
    test: /\b(child|children|kid|kids|son|daughter|family|baby)\b/i,
    lines: [
      'Children, aye? Keep them close. There is an empty chair up here too.',
      'Do they know you are calling an old lighthouse keeper?',
      'A house full of children sounds warmer than this tower.',
    ],
  },
  {
    test: /\b(what happens (to|when|if) the light|light goes out|why (are you|do you) still|why not (go|come)|you should (go|come|sit)|go down the stairs)\b/i,
    lines: [
      'The light will turn without me. It always does.',
      'I know what is at the bottom of the stairs. That is why I am still up here.',
      'You are kind. But the lamp needs trimming first.',
    ],
  },
  {
    test: /\b(what are you doing|what do you do|right now|doing\?)\b/i,
    lines: [
      'My rounds. The light must turn, whatever else happens.',
      'I am holding the phone and waiting for you to speak.',
      'Trimming the lamp. It always needs trimming.',
    ],
  },
  {
    test: /\b(i like|i really like|my name is|call me|my father|my mother|my wife|my husband)\b/i,
    lines: [
      'I will put that in the logbook. Say it again, slower, if you would.',
      'You can tell me. This line is poor, but I am listening.',
      'Aye. I will remember that, even if the county forgets the rest.',
    ],
  },
  {
    test: /\b(are you (ok|okay|alright)|how are you|you okay)\b/i,
    lines: [
      "Aye. It's the wind that carries. I am here.",
      'I am tired, but the light is all that matters.',
      'Ask me again in an hour. I may have a different answer.',
    ],
  },
  {
    // Short acknowledgements are the most common turns in a real call. Letting
    // them fall through to the positional script made Marlow answer "Okay."
    // with an unrelated story beat.
    test: /^\s*(?:ok(?:ay)?|right|yes|yeah|aye|sure|alright|i see|go on|mhm|mm)\b[.!?\s]*$/i,
    lines: [
      'Aye. Go on, then.',
      'I am listening.',
      'Tell me more. The night is long.',
    ],
  },
  {
    test: /\b(thank|thanks)\b/i,
    lines: [
      'No thanks needed. Stay on the line a while.',
      'You are kind. It has been a long night.',
      'Aye. You have a good voice for this line.',
    ],
  },
];

/** Closing lines for the final beats, keyed by the trust-gated ending. */
const OFFLINE_FAREWELL = {
  gentle: [
    'Stay with me a moment. I am going down now.',
    'Aye. Goodnight, then. The light is in your hands.',
  ],
  rounds: [
    'One more round first. That is all.',
    'I will be at the lamp when you hang up.',
  ],
  static: [
    'Do not call back.',
    'Goodnight.',
  ],
};

/** Pick an unused line from a pool, remembering what this call has already said. */
function pickOfflineLine(session, key, lines) {
  if (!session) return lines[0];
  session.offlineSeen ??= new Set();
  const unused = lines.filter((l) => !session.offlineSeen.has(`${key}:${l}`));
  const pool = unused.length ? unused : lines;
  const line = pool[Math.floor(Math.random() * pool.length)];
  session.offlineSeen.add(`${key}:${line}`);
  return line;
}

/** Pull simple, durable facts out of a caller turn without an LLM. */
function rememberFromUtterance(session, utterance) {
  if (!session || !utterance) return;
  const text = String(utterance).trim();
  const add = (fact) => {
    if (fact && !session.logbook.includes(fact)) session.remember(fact);
  };
  let m = /\bmy name is\s+([A-Z][a-z]{1,20})/i.exec(text);
  if (m) add(`caller's name is ${m[1]}`);
  m = /\bI (?:really )?like\s+([^.?!,]{2,48})/i.exec(text);
  if (m) add(`caller likes ${m[1].trim()}`);
  m = /\bmy (father|mother|wife|husband|son|daughter|children|kids)\b/i.exec(text);
  if (m) {
    const word = m[1].toLowerCase();
    const plural = word === 'children' || word === 'kids';
    add(`caller has ${plural ? '' : 'a '}${word}`);
  }
}

/**
 * Pick a line that actually answers the caller when no model is available.
 * Falls back to the positional script for turns with no recognised intent.
 */
export function offlineReply(session, utterance, beat, ending, index, trust = 50) {
  const text = String(utterance || '');
  rememberFromUtterance(session, text);

  // Once the story is closing, a farewell should sound like an ending rather
  // than another beat line about the lamp.
  if ((beat ?? session?.beat ?? 1) >= 4 && /\b(goodnight|goodbye|bye|i have to go|i need to go)\b/i.test(text)) {
    const lines = OFFLINE_FAREWELL[ending] || OFFLINE_FAREWELL.rounds;
    return pickOfflineLine(session, `farewell:${ending}`, lines);
  }

  const intent = OFFLINE_INTENTS.find((i) => i.test.test(text));
  if (intent) return pickOfflineLine(session, intent.test.source, intent.lines);
  return offlineLine(beat ?? session?.beat ?? 1, ending ?? session?.ending(), index, trust ?? session?.trust ?? 50);
}

/**
 * Pick the next positional line of the offline script for this session.
 *
 * @param {number} beat    1..5
 * @param {string} ending  'gentle' | 'rounds' | 'static' — only used at beat 5
 * @param {number} index   how many lines this beat has already spoken
 * @param {number} [trust] 0..100; flips beat 2 between its warm and cold faces
 */
export function offlineLine(beat, ending, index, trust = 50) {
  // A plain non-negative index. A negative index looked up lines[-1] and
  // returned undefined, which became "...Aye." — the exact canned line the
  // offline script exists to avoid.
  const i = Math.max(0, Math.floor(Number(index) || 0));

  if (beat >= 5) {
    const lines = (OFFLINE[5] && OFFLINE[5][ending]) || OFFLINE[5].rounds;
    return lines[Math.min(i, lines.length - 1)];
  }

  const b = OFFLINE[beat] || OFFLINE[1];
  // Beat 2 has two faces chosen by trust. Everything else is a plain list.
  const lines = Array.isArray(b) ? b : b[trust < 40 ? 'cold' : 'warm'];
  return lines[Math.min(i, lines.length - 1)];
}
