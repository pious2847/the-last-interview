# THE LAST INTERVIEW — Concept Lock

**Track:** 2 — The Voice-First NPC
**Stack:** Twilio Conversation Relay + Groq (or Gemini / OpenAI) + ElevenLabs TTS + Deepgram STT
**One-liner:** You call a payphone on a pier at 2am. Someone has been waiting there for forty years. He does not know the tower comes down tomorrow. He is deciding, tonight, whether to leave.

---

## The Premise

**Character:** Marlow Finch, 71, night keeper of the Bellweather Pier lighthouse.
**The truth:** The lighthouse was decommissioned in 1986. Marlow never left. He still does his rounds, still logs the ships, still takes calls on the pier's payphone — a number that shouldn't still work.
**The caller:** You. You dialed a dead number and he answered.

**Why he's calling (the dramatic engine):**
Tonight is the night the county tears the tower down. Marlow has one call left before the crew arrives. He doesn't know why he dialed *you*. He suspects — and this is the emotional core — that you're someone he needs to talk to before he goes.

**The player's job:** You have no stated goal. That's the design. The agent's job is to *pull* a goal out of you.

---

## Why This Wins

1. **It cannot be mistaken for an assistant.** There is no task, no FAQ, no "how can I help you today." The moment a judge hears it, they know this is a different category of thing.
2. **Track 2 will be under-populated.** Track 1 will have 40 AI receptionists. Character work is judged on craft, and craft is where a solo builder can out-execute a big team.
3. **It's a demonstration of *restraint*.** The hardest thing in voice AI is making an agent that does *less* than it can. Marlow interrupts himself, loses his train of thought, goes quiet. That reads as genius to a technical judge.
4. **The demo video writes itself.** One call. One unbroken take. One line at the end that makes people sit back.

---

## The Three Mechanics (the whole build)

Everything else is writing. These three are the engineering.

### 1. Mood State — the NPC remembers how you treat him
A single number, 0–100, `trust`. Stored per-session. Never spoken aloud.

| Signal | Δ trust |
|---|---|
| You ask if he's okay / how he is | +6 |
| You ask his name, or about himself / Ilse | +6 |
| You thank him | +6 |
| You interrupt him twice inside a minute | −5 |
| You correct him about the year | −8 (first time), −2 (after) |
| You say "I have to go" / goodbye | −10 |
| You're rude, dismissive, or call him a bot | −10 |

Warm and cold signals are mutually exclusive per turn: a warm match adds +6
once, a cold match subtracts −10 once, and leaving subtracts a further −10.

> These are the values actually implemented in `src/prompt.js` (`scoreTrust`),
> not aspirational. The regexes are listed in that file — read them, don't trust
> this table.

`trust` gates three endings and changes *how* he speaks: at low trust he gives short, flat answers; at high trust he volunteers memories unprompted.

**Why it matters:** this is the mechanic that makes judges lean forward. It is also cheap to build — one number, a prompt injection, no extra LLM call.

### 2. The Beat — deliberate silence as a feature
Before Marlow answers anything emotionally loaded, he takes a breath. We implement this as a real delay: on red-flag phrases ("my wife", "the light", "1986", "leaving"), the server waits 700–1100ms *before* sending the first text token.

**Why it matters:** nobody else in the hackathon will have programmed hesitation. It is the single highest-leverage 20 lines of code in the project.

### 3. The Remembered Object — callbacks within the call
Marlow keeps a **logbook**. Any concrete noun the caller mentions gets written into it. Ten turns later, he may reference it: *"You said your father was a sailor. Was he? Or am I mixing you up with someone."*

Implementation: the reply call appends an unspoken `[[m:fact]]` tag after the
spoken line. That tag is stripped before TTS, stored in a per-session `memories[]`
array, and re-injected into the prompt as "things you remember the caller
saying." A separate extraction call was tried first and abandoned — it doubled
the request count and made long calls stall on the free tier. If the model
drops the tag, a cheap best-effort extraction handles the few utterances that
look like they carry a fact.

**Why it matters:** this is what separates an NPC from a chatbot with a costume.

---

## The Call Structure (5 beats, ~8 minutes)

The agent is a **state machine** with five scenes. It can only advance forward, but it can stall.

| # | Beat | Trigger to advance | What happens |
|---|---|---|---|
| 0 | **The Pickup** | caller says anything | "Bellweather Light. Marlow speaking." (No greeting. No "how can I help.") |
| 1 | **The Log** | caller asks who he is / 3 turns pass | He's mid-rounds. Asks the caller to help him log a ship. Tests if you're real. |
| 2 | **The Wrong Year** | caller mentions the date/year, or 4 turns pass | He insists it's 1986. First trust test. Denial is the character, not a bug. |
| 3 | **The Wife** | trust ≥ 40, or caller asks about the tower closing | He tells you about Ilse. This is the emotional peak. |
| 4 | **The Choice** | after Beat 3 resolves | He asks you, directly: should he go down the stairs? |
| 5 | **Ending** | caller answers | Three endings, gated by trust. |

**Endings:**
- **trust ≥ 70 — "The Light Goes Out Gently."** He goes down. He asks you to stay on the line. He describes the stairs. Then: *"It's alright. It's alright. I've had a good run of it."* Click.
- **trust 30–69 — "The Rounds."** He decides to do one more round first. The call ends with him walking away from the phone, still talking, not to you. Click mid-sentence.
- **trust < 30 — "Static."** He decides you're not real — a wrong number, a prank. He hangs up politely. *"Whoever you are. Don't call back."* Click.

All three are good endings. Low trust isn't a "loss" — it's a different, colder story. **Do not build a fail state.**

---

## Voice Direction (the make-or-break)

- **TTS:** ElevenLabs, default provider in Conversation Relay. Pick a **male, 60s, gravelly, unhurried** voice. Do not pick anything "warm" or "friendly" — Marlow is tired, not kind.
- **Speed:** slightly slow. Never bright.
- **STT:** Deepgram `nova-3-general`, `telephony` model. Add `hints` for period vocabulary: `lighthouse, Fresnel, tender, fog signal, keeper, logbook, Bellweather, Ilse`.
- **Pacing rules for the prompt:**
  - Max 2 sentences per turn, except Beat 3.
  - Never use exclamation marks.
  - Never say "I understand" or "I'm here for you."
  - He asks more questions than he answers.
  - He trails off with "—" at least twice per call.
- **Interruption:** set `interruptible="speech"` so the caller can barge in. Then *use* the `interrupt` event: if interrupted mid-sentence twice within 60s, −5 trust.

---

## What We Deliberately Don't Build

Write this list into your README. Judges respect scope discipline more than feature count.

- ❌ No dashboard. (This isn't a business tool.)
- ❌ No database. Sessions live in memory; the logbook dies with the call. That's thematically correct.
- ❌ No multi-character. One man, one pier.
- ❌ No web UI for the caller. The phone *is* the interface.
- ✅ One tiny debug page (`/debug`) showing trust, beat, logbook — for the video only, 10 minutes of work, huge demo value.

---

## The Submission Sentence

> "A voice-first NPC you reach by dialing a disconnected number. He's been waiting forty years for someone to tell him it's alright to leave. He remembers what you say. He notices if you're cruel. There is no right answer — only three endings."

That's the whole pitch. If you can't say it in one breath, it's too complicated.

---

## Mapping to the official judging criteria

The Devpost brief scores five criteria. Here is where each one is answered, and
by what artifact — so nothing is claimed that the video doesn't show.

| Criterion | Our answer | Where it's demonstrated |
|---|---|---|
| **Technological Implementation** | Conversation Relay with a real WebSocket loop: `setup` / `prompt` / `interrupt` / `dtmf` / `error`, streaming replies, in-flight abort on barge-in, per-connection turn serialisation, multi-provider failover, watchdogs that guarantee the call never dead-ends | `server.js`, the `/debug` overlay showing live state, `docs/ARCHITECTURE.md` |
| **Design** | Sentence-batched streaming for prosody, deliberate hesitation as silence, a fitted voice, error handling that keeps the character in-world ("the line is poor tonight") instead of breaking | The 0:12–0:40 split-screen section of the video |
| **Potential Impact** | *Memorable experience people want to call back.* The pitch is explicitly **not** a task-completion bot — it's a phone call worth having. The novelty claim is that a voice agent can be the opposite of useful and still be worth your time | The cold ending vs. the gentle ending in the video — same number, two different characters |
| **Innovation/Idea** | The LLM never owns the outcome. Server-owned deterministic trust, programmed hesitation, an NPC that punishes interruption, three endings gated on treatment. This is not a support bot with a costume | The debug numbers moving during the call; the two-endings cut |
| **Presentation** | Live call in the first 15 seconds, no setup footage, no dead air, burned-in subtitles, under 3 minutes | The whole video |

### The weakness we have to design around

**Potential Impact is our weakest criterion** and it will be judged against
Track 1's agents, which solve real problems for real audiences. We can't win
that comparison on substance — a ticket-resolving hotline genuinely helps
somebody.

So we don't enter that comparison. The criterion explicitly offers an
alternative: *"or create a memorable experience people want to call back."* The
whole submission leans on that clause, which means:

1. **The video must show two different outcomes from the same number.** One
   great call could be a scripted recording. Two calls, one cold, proves
   simulation.
2. **The phone number must be in the video, dialable.** The brief asks for a
   number judges can call. A memorable-experience claim that nobody can verify
   is a claim.
3. **We must never say "AI assistant."** The category error is the single
   biggest risk to the Impact score — if a judge files this under "yet another
   chatbot", we lose Track 2's identity entirely.

### The name

**"The Last Interview"** is good but it's a spoiler-leaning, slightly vague
name — a judge sees it in the gallery with 200 entries and learns nothing.
Stronger options, in order of preference:

- **THE LAST INTERVIEW** — keep it. It's evocative, it reads as a title, and
  it doesn't explain itself. The subtitle carries the explanation:
  *"A phone number disconnected in 1986. It still rings."*
- Alternative: **BELLWEATHER LIGHT** — the name of the light itself. More
  mysterious, less descriptive.
- Avoid: anything with "AI", "voice", "agent", or "bot" in it. Those words
  file you into Track 1 in the judge's head before they press play.

### The number

Judges are given the number to dial. This is the most important line in the
entire submission and it is very easy to forget.

**The current number is on a Twilio trial account.** A trial account cannot
receive calls from outside the account — a judge dialing it will hear nothing.
This must be upgraded before submission, and the number must be proven
answerable from an outside line.
