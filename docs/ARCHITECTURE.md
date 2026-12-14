# Architecture — The Last Interview

How the Twilio voice stack connects to the AI backend, and what we own versus
what Twilio owns.

---

## The division of labour

The single most important architectural decision: **Twilio owns the voice
plane, we own the dramaturgy.** We never touch audio. We never transcribe. We
never synthesise. We only decide *what Marlow says* and *when he says it* —
and we control the story state that makes each utterance different.

| Layer | Owner | Responsibility |
|---|---|---|
| Telephony / SIP | Twilio | Call routing, media plane, billing |
| Speech-to-text | Twilio (Deepgram) | Stream caller speech as `{type:"prompt"}` frames |
| Text-to-speech | Twilio (ElevenLabs) | Speak our `text` frames back to the caller |
| Turn-taking | Twilio | Detect end-of-turn via `turnMinSilence` |
| Barge-in | Twilio | Emit `interrupt` when the caller talks over Marlow |
| **Trust score** | **Ours** | Deterministic regex scoring — the LLM never owns it |
| **Beat / story state** | **Ours** | 5-beat state machine gating what Marlow may say |
| **Hesitation** | **Ours** | Server-side delay before emotionally loaded replies |
| **Reply content** | **Ours (LLM)** | Groq / Gemini / OpenAI, streamed |
| **Memory** | **Ours** | Logbook extraction + re-injection |

---

## The full path of one turn

```
① CALLER SPEAKS
   Caller → Twilio media plane → Deepgram → transcription
   Relay sends us:  { "type": "prompt", "interim": false, "transcript": "..." }

② WE SCORE THE CALLER
   scoreTrust(session, utterance) → { delta: -5, reason: "cold" }
   Regex match in src/prompt.js. No LLM call. Deterministic.

③ WE ADVANCE THE STORY
   Maybe advance beat (trust ≥ 40 unlocks Beat 3, Ilse).
   Maybe hesitate (utterance mentions Ilse / 1986 / the stairs → +700-1100ms).

④ WE COMPOSE THE PROMPT
   BASE_PROMPT (character)
   + BEATS[beat] (current scene)
   + ENDINGS[ending]  (if beat 5)
   + trustDescriptor(trust) → prose, not a number
   + "YOU HAVE ALREADY SAID THESE" (last 3 assistant lines)
   + "THINGS YOU REMEMBER THE CALLER SAYING" (logbook, last 5)

⑤ WE CALL THE LLM AND STREAM
   POST {LLM_BASE_URL}/chat/completions
   { model, messages, temperature: 0.85, max_tokens: 600, stream: true,
     reasoning_effort: "low" }
   → we accumulate deltas, flush on sentence boundaries to Relay as
     { "type": "text", "token": "...", "last": false, interruptible: true }

⑥ WE CLOSE THE TURN
   { "type": "text", "token": "", "last": true }
   Twilio now listens for the caller.

⑦ WE EXTRACT MEMORIES (inline, off the critical path)
   The same reply carries `[[m:fact]]` tags after the spoken line. They are
   stripped before TTS by the stream loop and stored in session.logbook, then
   re-injected from step ④ onward. A separate extraction call runs only when
   the inline tags produced nothing.
```

Memory used to be a **second LLM call per turn** — and that is what made long
calls impossible on the free tier. Measured, Groq allows 100 requests per
*hour* and an 8000-token window per turn; a second call doubles the cost of
every turn for a fact that may not exist. So the reply now carries its own
bookkeeping: `[[m:father was a sailor]]` rides on the same response, is cut
out before the audio leaves the server, and never reaches the caller.

The risk is the model confusing bookkeeping with dialogue — an earlier version
had Marlow answer a caller's "my father was a sailor" with *his own* memory
line. The rule now says plainly that the tag is not part of the answer, and
records what the caller said.

---

## Session lifecycle

```
Twilio  ──POST /twiml──▶  our server
   │                          │
   │◀── TwiML <Connect> ─────┤
   │      <ConversationRelay    │
   │        url="wss://.../ws"> │
   │                          │
   │                      WebSocket opens
   │                          │
   │──── {type:"setup"} ────▶│  create or RESUME session
   │                          │
   │◀── {type:"text"} ───────┤  welcomeGreeting from TwiML
   │                          │
   │──── {type:"prompt"} ───▶│  ... the conversation ...
   │                          │
   │──── {type:"interrupt"} ▶│  abort in-flight stream, penalise trust
   │                          │
   │──── {type:"dtmf"} ─────▶│  log keypress
   │                          │
   │  call ends              │
   │──── ws close ──────────▶│  session.hungUp = true
```

**Reconnects survive.** TwiML sets `applicationReconnect="true"`. On a `setup`
frame carrying a `sessionId` we already know, we resume the existing session —
the caller's trust and logbook survive a network blip.

**The logbook dies with the call.** There is no database. This is thematically
correct (Marlow's own logbook is the only record, and it's lost too) and it
keeps the build small.

---

## Resilience

| Failure | Response |
|---|---|
| Primary LLM errors or times out | Automatic failover to the next configured provider (groq → gemini → openai) |
| Provider hits its daily request quota | Marked exhausted for the actual reset window, read from the error body; skipped for the rest of that window instead of retried |
| Every provider out of quota | Hand-written per-beat script keeps Marlow in character and still reaches a trust-gated ending |
| All providers fail, quota not involved | Marlow says *"…Aye."* and the call continues |
| Model returns an unspeakable/truncated reply | Retry with the next provider — **but only if nothing has been spoken yet** (`committed` flag) |
| A turn hangs | 18s watchdog wraps the turn; a closing `last:true` frame is always emitted |
| Caller stops talking | 20s silence watchdog advances the story so the call doesn't dead-end |
| Caller hangs up | `session.hungUp` stops the silence watchdog from penalising a closed call |
| Model streams slowly | 6s stall watchdog aborts and fails over |
| Relay sends two prompts at once | Every turn is queued onto one promise chain per connection |

**The `committed` flag.** This is the subtle one. We buffer the first fragment
of a reply until we're sure the stream is viable. If the model then truncates
(`finish_reason: "length"`) or returns something unspeakable, we can safely
retry with another provider. Once the first fragment has been flushed to
Relay, retrying would make Marlow say the same thing twice — so we never
retry after that point.

---

## Configuration

Everything tunable is an environment variable, parsed **once at boot** through
a `num()` helper. (Raw `process.env` values are strings; `'700' + 0.27` is
`"7000.27"` — an eleven-minute pause instead of 700ms, and it presents as a
hang rather than a bug.)

| Variable | Purpose |
|---|---|
| `HOSTNAME` | Public tunnel hostname — used to build the `wss://` Relay URL |
| `PORT` | HTTP port (3000) |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` | Twilio API |
| `LLM_BASE_URL` / `LLM_MODEL` / `LLM_PROVIDER` | Primary LLM (OpenAI-compatible) |
| `GROQ_API_KEY` | Groq — free, fastest, primary |
| `GEMINI_API_KEY` | Google AI Studio — free fallback |
| `OPENAI_API_KEY` | Paid last resort |
| `TTS_PROVIDER` / `TTS_VOICE` | ElevenLabs provider + voice id |
| `STT_PROVIDER` / `STT_MODEL` / `STT_HINTS` | Deepgram model + period-vocabulary hints |
| `TURN_MIN_SILENCE` | ms of silence before the caller's turn is considered over |
| `HESITATION_MIN` / `HESITATION_MAX` | Deliberate pause range before loaded replies |
| `FORCE_ADVANCE_TURNS` | Turns without progress before the story nudges forward |

---

## Why Conversation Relay

The brief allows four options: Conversation Relay, Agent Connect, Media
Streams, or Elastic SIP Trunking. We chose **Conversation Relay** because it
sits exactly at the right altitude for Track 2:

- **We don't write audio code.** Relay gives us STT, TTS, turn-taking and
  barge-in for free. In a 40-hour hackathon, audio plumbing is the thing
  that eats your weekend and leaves you with nothing to show.
- **Barge-in is a first-class event.** `<ConversationRelay interruptible="speech">`
  gives us `interrupt` frames *with* the partial transcript. Marlow noticing
  that you cut him off — and caring — is the whole mechanic, and it's only
  possible because the event is structured rather than inferred.
- **We keep the drama.** Because Relay handles the voice plane, the server can
  do things a normal "text-in/text-out" bot can't: **delay** the first token
  to simulate a breath, stream in sentence-sized phrases so prosody survives,
  and abort an in-flight reply the instant the caller barges in.

Agent Connect is the recommended path for Track 1 (real workflow automation),
but Track 2 is character work — and character work is exactly where you want
to own the timing.
