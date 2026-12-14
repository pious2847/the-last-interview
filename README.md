# THE LAST INTERVIEW

> **Dial a number that was disconnected in 1986. It still rings.**
>
> A voice-first NPC — Marlow Finch, 71, night keeper of the Bellweather Pier
> lighthouse. He believes it is 1986. The tower comes down tomorrow. He doesn't know.
>
> He remembers what you say. He notices if you're cruel. **There are three endings,
> and he decides which one you get.**

**Twilio Voice AI Hackathon — Track 2: The Voice-First NPC**

```
   YOU                          TWILIO                      YOUR SERVER
    │                              │                             │
    │──── dials ──────────────────▶│                             │
    │                              │── POST /twiml ─────────────▶│
    │                              │◀── <ConversationRelay> ─────│
    │                              │                             │
    │──── "who is this?" ─────────▶│  Deepgram STT               │
    │                              │──── {type:"prompt"} ───────▶│
    │                              │                             │  trust ±
    │                              │                             │  beat gating
    │                              │                             │  hesitation
    │                              │◀── {type:"text"} ───────────│  Groq (LLM)
    │◀─── ElevenLabs TTS ──────────│                             │
    │                              │                             │
    │──── interrupts mid-sentence ▶│──── {type:"interrupt"} ────▶│  trust −5
```

---

## The one-paragraph answer

**Who it is for.** Callers who are alone at 2am and want a conversation, not a
task. Marlow isn't a customer-service bot wearing a costume — he's a person with
one call left before the county tears down his tower, and he needs to know whether
*you* are real before he goes down the stairs.

**What it does.** It runs a live phone conversation with a fixed character who
has a point of view, an interior life, and an opinion about you. The
conversation is *scored* by the server in real time — interrupt him, correct
him, or rush him and he closes up; ask about him, say his name, or ask if he's
alright and he opens up. Trust decides which of three endings you get. He
remembers facts you volunteer and throws them back at you ten turns later.

**How Twilio powers it.** Twilio Conversation Relay owns the entire voice
plane: Deepgram streams the caller's speech in, ElevenLabs speaks Marlow's
replies back out, and Twilio handles barge-in (`interrupt`) events mid-sentence.
Our server owns the *dramaturgy* — a deterministic trust score, a five-beat
state machine, deliberate hesitation before emotionally loaded lines, and
sentence-batched streaming so he speaks in phrases rather than word-chunks.

---

## Why this isn't another chatbot on a phone line

Almost every voice agent in the wild is built to **be useful**. It takes a
booking, resets a password, routes a ticket. It's optimised to end the call
quickly and leave the caller satisfied.

This one is optimised to be **worth calling back**. That's the entire thesis,
and it's a harder problem than it sounds:

| The standard voice agent | Marlow |
|---|---|
| Minimises call duration | Wants the call to last |
| Says "How can I help you?" | Says "Bellweather Light. Marlow speaking." |
| Never pauses — latency is a defect | **Pauses on purpose.** 700–1100ms of real silence before anything loaded |
| Agrees with everything you say | **Disagrees with you.** Tells you the year is wrong |
| Ends the call politely | May hang up on you: *"Whoever you are. Don't call back."* |
| Forgets you when you hang up | Keeps a logbook, and dies with the call |
| Same output for every caller | **Three different endings**, gated on how you treated him |

The design principle: **a character you can interrupt and insult is more
believable than a character that says please and thank you.** Politeness is
what makes LLM voices sound like chatbots. Removing it is what makes them
sound like people.

### The three mechanics (this is the whole build)

**1. Trust is server-owned, and the LLM cannot fake it.**
A single 0–100 number per call, computed entirely by deterministic regex
matching in `src/prompt.js`. The model never sees or sets it — models are too
generous to be trusted with the drama. Ask if he's alright and it's +6;
correct the year and it's −8 (−2 after the first time); call him a bot and it's
−10. Two interruptions inside a minute cost −5. The number is invisible to the
caller and gates the ending.

**2. Hesitation is a feature.**
Before Marlow answers anything that touches Ilse, the year, or the stairs, the
server holds the reply back. Not filler words, not "Hmm..." — actual silence
before the first token. It's about 20 lines of code and it's the thing nobody
else in the hackathon will have built.

**3. The logbook.**
Concrete nouns the caller volunteers are extracted into a logbook and
re-injected into later turns as "things you remember the caller saying." Ten
turns in, he references your father's boat back to you. This is what separates
an NPC from a chatbot with a costume.

---

## Status

| Part | State |
|---|---|
| TwiML + Conversation Relay wiring | ✅ working |
| WebSocket message loop (setup/prompt/interrupt/dtmf/error) | ✅ working |
| Streaming replies, sentence-batched for prosody | ✅ working |
| Trust scoring (deterministic, server-side) | ✅ working |
| 5-beat state machine with gating | ✅ working |
| Deliberate hesitation before loaded lines | ✅ working |
| Logbook memory | ✅ working |
| Debug page for the demo video | ✅ working |
| Simulated call harness (gentle + hostile paths) | ✅ working |
| Multi-provider LLM failover (Groq → Gemini → OpenAI) | ✅ wired; only Groq key configured |
| Offline script when the daily quota is gone | ✅ working; intent-aware answers + logbook writes |
| Voice casting | ⬜ needs a real 71-year-old gravelly voice (`npm run voices`, requires an ElevenLabs key) |
| Permanent hosted deployment | ✅ deployed; Twilio webhook points at it |
| Public GitHub repo + license | ✅ https://github.com/pious2847/the-last-interview |
| Demo video | ⬜ not yet recorded |

Both simulated paths pass end to end: the gentle script reaches trust 68 /
ending `rounds`, the hostile script collapses to trust 0 / ending `static`.
Groq's free-tier daily request quota was exhausted during testing, so these
runs were exercised through the offline script; the model path was verified
separately at 304–1103ms per turn before the quota ran out.

### Before you submit

Three things will silently fail a submission. Full checklist in
[`docs/SUBMISSION.md`](docs/SUBMISSION.md).

1. **Upgrade the Twilio account off trial.** A trial account CAN receive calls
   from numbers you have verified, so your own test call works — but a judge's
   unverified number cannot reach the line. Upgrade before submission.
2. **Use the permanent host.** The service is deployed; the Twilio webhook
   already points at it. An old ngrok domain would die with the process.
3. **Rotate your Twilio auth token and Groq key.** Both have been in logs.

---

## Architecture

```
┌──────────┐   SIP    ┌──────────────────────┐   WebSocket   ┌──────────────┐
│  Caller  │◀────────▶│  Twilio Conversation │◀─────────────▶│  our server  │
│  (phone) │          │  Relay               │  JSON frames  │  (Node/WS)   │
└──────────┘          │  • Deepgram STT      │               └──────┬───────┘
                      │  • ElevenLabs TTS     │                      │
                      │  • barge-in detect   │                      ▼
                      └──────────────────────┘              ┌──────────────┐
                                                            │  Groq / Gemini│
                                                            │  (OpenAI-    │
                                                            │  compatible) │
                                                            └──────────────┘
```

**Frame protocol (server side):**

| Inbound from Relay | What we do |
|---|---|
| `setup` | Start or resume a session (survives reconnects) |
| `prompt` | Score trust → advance beat → compose prompt → stream reply |
| `interrupt` | Abort the in-flight stream, apply the interruption penalty |
| `dtmf` | Log the keypress |
| `error` | Log and keep the call alive |

| Outbound to Relay | What it means |
|---|---|
| `text` | A phrase of Marlow's speech, `interruptible` + `preemptible` |
| `text` (last) | End of turn — the caller's cue to reply |

### Things that took real debugging

- **Barge-in needs an abort handle.** `interrupt` has to cancel a
  half-spoken reply, not just cut the audio. Each turn holds a token; the
  interrupt handler flips it and the stream drops instead of talking over the
  caller.
- **Turns must be serialised.** Relay can deliver a second `prompt` while
  Marlow is still speaking. Every turn queues onto one promise chain per
  connection, or two streams talk over each other.
- **A reply must never end in dead air.** Every turn is wrapped in a watchdog
  and is guaranteed to emit a closing `last:true` frame, even if the model
  times out. If all providers fail, Marlow falls back to a short hand-written
  in-character script for the current beat, and the call still reaches one of
  the three trust-gated endings.
- **Sentence batching, not token streaming.** TTS that gets word-chunks
  sounds robotic. Replies are flushed on sentence boundaries (`[.!?…]`, never
  em-dash — a lone dash to TTS is silence), with a 140-char overflow break at
  the last comma.
- **A failed first attempt must not double-speak.** If the model truncates or
  returns something unspeakable, we retry with the next provider — but only
  if nothing has been spoken yet. A `committed` flag gates both the flush and
  the retry.
- **Numbers from `process.env` are strings.** Every numeric setting is parsed
  once at boot through a `num()` helper. Doing arithmetic on the raw value
  silently concatenates — `'700' + 0.27` is `"7000.27"`, an eleven-minute
  pause instead of 700ms, and the symptom looks like a hang rather than a bug.
- **The docs lie about rate limits.** Groq advertises 10 requests/minute; its
  headers say **100 per hour**. Sizing a limiter to the documented number made
  every turn pay a silence for a cap that didn't exist. The limiter now reads
  `x-ratelimit-*` off the response and paces to that.
- **A duration regex is a trap.** `/([\d.]+)(h|m|s|ms)/` parses `"870ms"` as
  870 *minutes*, because `m` is tried before `ms`. That turned a sub-second
  refill into a fourteen-hour one and froze the gate. Put `ms` first.
- **The quota header lies; the error body is right.** On Groq's per-day 429,
  `retry-after` says 24h while the message says "try again in 14m24s". Believing
  the header parks the provider for the rest of the session when it was about
  to come back.
- **The model's output is not the transcript.** The repetition guard can drop a
  sentence after the stream began. History records what the caller *heard*, not
  the raw concatenation of deltas — otherwise Marlow "remembers" lines he never
  said and then repeats them.
- **The model's output is not the caller's transcript.** Truncated replies
  were being stored raw, so the next prompt believed Marlow had already said
  sentences he never said — and he said them again. History now records what
  was actually spoken.

---

## LLM providers (free by default)

The agent is not locked to OpenAI. It speaks the OpenAI chat-completions
dialect, so any compatible provider works — and the free ones are *faster*,
which matters more than model quality in a phone call.

| Provider | Cost | Card needed | Why |
|---|---|---|---|
| **Groq** (primary) | Free | No | Fastest inference on the market. ~200–500ms responses. |
| **Google AI Studio** (fallback) | Free | No | 1M context, generous daily limits. |
| OpenAI | Paid | Yes | Only if you have credits. |

Configure in `.env`:

```bash
GROQ_API_KEY=gsk_...        # https://console.groq.com/keys  ← start here
GEMINI_API_KEY=...          # https://aistudio.google.com/apikey  ← optional backup
```

Failover is automatic and ordered: **groq → gemini → openai**. If a provider
errors or times out, the next one answers. If all fail, Marlow says
*"...Sorry. The line is poor tonight."* — the call never breaks.

And if the daily quota is gone entirely, the call still isn't over: Marlow
switches to a hand-written offline script. That script is not a fixed sequence
anymore — it matches what the caller actually said ("Who are you?", "Can you
hear me?", "Tell her...", short acknowledgements, a farewell), rotates through
several lines so nothing repeats, and writes simple volunteered facts into the
logbook. Unrecognised turns still fall through to the positional beat script,
so the story always reaches its trust-gated ending.

**The best fix is a second provider key.** `GEMINI_API_KEY` is wired already but
unset; the Gemini free tier is far more generous than Groq's 100 requests/day.
Add a key to `.env` and the call stays on the model path all the way through a
demo, which is what a judge should hear.

Check latency before you commit:

```bash
npm run test:llm
```

Under 700ms is great. Over 1200ms and the caller will feel the pause.

> **Note on limits.** Groq's free tier is **100 requests per day** and an
> **8000-token window** that refills in about five seconds — read off the
> `x-ratelimit-*` headers, not the docs, which for a long time disagreed. On a
> paid tier the latency numbers improve immediately; raise `LLM_RPM_LIMIT` and
> drop `LLM_TURN_TOKENS` in `.env`.

---

## Quick start

```bash
npm install
cp .env.example .env      # fill in HOSTNAME, TWILIO_*, GROQ_API_KEY
npm run check             # pre-flight: validates creds, numbers, webhook
npm start                 # http://localhost:3000
```

In another terminal:

```bash
ngrok config add-authtoken <YOUR_TOKEN>
ngrok http --domain=svelte-unannihilable-gibson.ngrok-free.dev 3000
```

> **Windows note:** the `winget` package ships an ancient ngrok (3.3.1) that your
> account rejects with `ERR_NGROK_121` — "agent version too old, minimum 3.30.0".
> Install the current build manually from https://ngrok.com/download and use that
> binary instead of the winget one.

Then in Twilio Console → Phone Numbers → your number → **A call comes in**:
- URL: `https://YOUR-DOMAIN.ngrok-free.dev/twiml`
- Method: `POST`

Or set it from the CLI:

```bash
node scripts/set-webhook.js
```

Call the number. Marlow answers.

### Test without a phone

```bash
npm run test:call                        # the gentle path, 12 turns
node scripts/wstest.mjs --script=hostile # the low-trust path, 5 turns
```

Simulates a call straight into the WebSocket and prints every line Marlow speaks
plus the final trust / beat / ending. Use it every time you change the prompt.

Two things worth knowing if you write your own harness: wait for the
`{type:'text', last:true}` frame before sending the next utterance (the server
serialises turns), and allow up to 180s for a full run — hesitation plus model
time adds up.

### Pre-flight check

```bash
npm run check
```

Validates credential shapes, confirms your Twilio account is live, lists your
numbers and whether their voice webhook points at your tunnel, and probes the
tunnel. Run it before every demo.

It also warns about the two things that silently ruin a submission:

- **A trial Twilio account.** Your verified phone can call in and test fine,
  but a judge's unverified number cannot — the call would go nowhere, and it'd
  look like the project is broken rather than unfunded.
- **The placeholder voice.** `npm run check` tells you when `TTS_VOICE` is
  still the default.

### Cast the voice

Marlow needs a male, 60s-70s, gravelly, unhurried voice — tired, not warm.
Don't pick anything "friendly". The shipped default is a placeholder that will
speak but sounds nothing like him, and **"a fitting voice" is a scored judging
criterion**.

```bash
npm run voices                          # list and rank candidates
node scripts/voice-audit.js <voice_id> # preview one on Marlow's actual lines
```

The tool fetches the ElevenLabs library, ranks voices against what Marlow
needs, and renders a sample using his real dialogue — not a generic demo
sentence. Then set it in `.env`:

```bash
TTS_VOICE=<the id you liked>
```

If the library has nothing right, the free tier includes **Voice Design**: go to
elevenlabs.io/app/voice-lab and describe a 71-year-old gravelly lighthouse
keeper.

---

## Debug page

`http://localhost:3000/debug` — live trust, beat, ending, logbook, transcript.
This is the overlay that goes in the demo video. It polls `/debug.json`.

---

## Project layout

```
server.js              Express + ws. TwiML, turn loop, state transitions.
src/session.js         One call = one Session. In-memory by design.
src/prompt.js          Marlow's mind: prompt composition + trust rules.
scripts/check-config.js Pre-flight validator. Run before every demo.
scripts/test-llm.js    Latency + failover check across providers.
scripts/set-webhook.js Points the phone number at your tunnel.
scripts/wstest.mjs     Offline call simulator.
scripts/voice-audit.js Ranks ElevenLabs voices against Marlow's needs.
ngrok.yml              Tunnel config (gitignored — holds your authtoken).
docs/CONCEPT.md        The design. Read this first.
docs/BUILD_PLAN.md     16-day schedule.
docs/PROMPT.md         Prompt + tuning rules + anti-patterns.
docs/DEMO_SCRIPT.md    Shot-by-shot video plan.
docs/ARCHITECTURE.md   How the voice stack connects to the AI backend.
docs/SUBMISSION.md     Paste-ready Devpost text + pre-submission checklist.
```

---

## What we deliberately didn't build

- No dashboard — the phone is the interface.
- No database — see above.
- No multi-character — one man, one pier.
- No web UI for the caller.

Scope discipline is a feature. Judges read the repo.

---

## License

MIT — see [LICENSE](LICENSE).
