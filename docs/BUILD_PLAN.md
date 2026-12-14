# BUILD PLAN — 16 Days, Solo

Deadline: **Jan 25, 2027, 5:00pm PT**. Treat **Jan 20** as your real deadline (video + README + license need buffer).

Hard rule: **you must be able to make a real phone call and hear Marlow speak by end of Day 2.** If that slips, the project dies. Everything else is negotiable.

---

## Day 0 — Accounts (do this first, ~45 min)

Do not skip. Trial accounts have gotchas that cost a day if you hit them late.

- [ ] Twilio trial account → https://www.twilio.com/try-twilio
- [ ] Buy a US local number with **Voice** capability (~$1.15/mo). Trial credit covers it.
- [ ] Accept the **Predictive and Generative AI/ML Features Addendum** in Console → this is a hard prerequisite for Conversation Relay. It is buried; search Console for "AI" if you can't find it.
- [ ] Verify your own phone as a **Verified Caller ID** (trial accounts can only call verified numbers).
- [ ] OpenAI API key (or Anthropic — see Day 2 note).
- [ ] ngrok account → claim a **free static domain**. Do this now; dynamic URLs will waste hours.
- [ ] `git init` the repo, add MIT license, first commit.

**Costs:** ~$1/mo number + pennies of API. Trial credit is plenty.

---

## Day 1 — Hello, Voice (the day that matters)

**Goal:** call your number, hear a hardcoded sentence spoken by Conversation Relay.

- [ ] `npm init`, install `express`, `ws`, `dotenv`, `twilio`, `openai`
- [ ] `POST /twiml` returns:
  ```xml
  <Response>
    <Connect action="/call-ended">
      <ConversationRelay url="wss://YOUR-DOMAIN.ngrok-free.app/ws"
                         welcomeGreeting="Bellweather Light. Marlow speaking."
                         ttsProvider="ElevenLabs"
                         voice="YOUR_VOICE_ID"
                         transcriptionProvider="Deepgram"
                         speechModel="nova-3-general"
                         interruptible="speech" />
    </Connect>
  </Response>
  ```
- [ ] `ws` server on `/ws`, log every inbound message raw
- [ ] On `setup` → log `sessionId`, `from`
- [ ] On `prompt` with `last: true` → send back a fixed `text` token: `"Aye. Who's this?"`
- [ ] Point number's Voice webhook to `https://YOUR-DOMAIN.ngrok-free.app/twiml` (HTTP POST)
- [ ] Call it. Hear the voice.

**Definition of done:** you have a recording of Marlow saying two lines on a real phone call.

⚠️ **If ElevenLabs voice selection fights you**, fall back to `ttsProvider="Google"` + `voice="en-US-Chirp3-HD-Charon"` to unblock, and come back to voice casting on Day 3. Do not burn Day 1 on voice shopping.

---

## Day 2 — Real LLM in the loop

**Goal:** actual conversation, with history and interruptions.

- [ ] Build `Session` class: `{ sessionId, history[], trust, beat, logbook[], startedAt }`
- [ ] On `prompt(last: true)`: append to history → call LLM with system prompt + history → **stream** tokens back as `{type:"text", token, last:false}`, then `last:true`
- [ ] Handle `interrupt` → abort in-flight stream (set a flag, stop sending tokens)
- [ ] Handle `dtmf` → ignore for now, log it
- [ ] Handle `error` → log loudly, don't crash
- [ ] `GET /debug` → tiny HTML page polling session state (trust, beat, logbook). 30 lines.

**Streaming note:** send first token as soon as it arrives. If you wait for the full response, latency will kill the feel. Target **< 900ms** from caller-stops-talking to first audio.

**Provider note:** OpenAI `gpt-4o-mini` or `gpt-4.1-mini` is fine and cheap. Anthropic `claude-sonnet` gives better period prose but slower. Start with whichever key you have; A/B on Day 8.

---

## Day 3 — Voice casting & pacing (craft day, no new features)

This day is what separates you from everyone else.

- [ ] Audition 8–12 ElevenLabs voices against this line: *"Bellweather Light. Marlow speaking. ...Aye. I'm here."*
- [ ] Pick the one where the pause before "Aye" feels earned
- [ ] Tune `stability` and `similarity` — lower stability = more variation but more drift. Start `0.45 / 0.75`.
- [ ] Write the **system prompt v1** (see PROMPT.md) — this is 60% of the product
- [ ] Add `hints="lighthouse,Fresnel,tender,fog signal,keeper,logbook,Bellweather,Ilse"`
- [ ] Tune `eotThreshold` / `turnMinSilence` so he doesn't talk over you — try `turnMinSilence` around 500–700ms

**Do 10 test calls.** Write down every time he sounded like an AI. Each one becomes a prompt rule.

---

## Day 4–5 — The state machine

- [ ] Implement 5 beats as explicit states with `advance()` guards
- [ ] Beat-specific prompt fragments injected per turn (don't put all 5 beats in one giant prompt — the model will rush ahead)
- [ ] The `[BEAT]` marker tells the LLM where it is and what it may/may not do yet
- [ ] Gate Beat 3 behind `trust >= 40`
- [ ] Three endings wired to trust thresholds
- [ ] **Force-advance timer:** if a beat stalls > 6 turns, nudge forward. Never let a caller get stuck.

---

## Day 6 — Trust mechanics

- [ ] Implement the signal table from CONCEPT.md
- [ ] Trust adjustments must be **server-side**, not LLM-decided (the model will be too generous)
- [ ] Interrupt tracking: count interrupts within rolling 60s window
- [ ] Silence tracking: `setTimeout` reset on each `prompt`
- [ ] Inject trust into prompt as a *description*, never a number: "He is guarded and answers briefly" vs "He has decided to trust this caller"

---

## Day 7 — The Beat (hesitation) + logbook memory

- [ ] Red-flag phrase list → delay 700–1100ms before first token
- [ ] Careful: delay must not look like a hang. No filler audio. Real silence is the point.
- [ ] Logbook: each turn, LLM returns `{"reply": "...", "remember": ["father was a sailor"]}` — parse JSON, push to `logbook[]`
- [ ] Re-inject last 5 memories into prompt
- [ ] Add `memories` to debug page

---

## Day 8 — Hardening (boring, essential)

- [ ] **Latency audit:** instrument time from `prompt.last` → first token sent. Log p50/p95. Fix the worst.
- [ ] Handle dropped websocket → `applicationReconnect="true"` in TwiML
- [ ] Handle caller hanging up mid-sentence (no crash on closed socket)
- [ ] Handle LLM timeouts → fallback line: *"...Sorry. The line's poor tonight."*
- [ ] Handle empty/short prompts ("uh", "mm") → don't advance beat, gentle prompt
- [ ] 20 test calls, log all transcripts to `/transcripts/*.json` for prompt tuning

---

## Day 9–10 — Prompt tuning sprint

This is where the project becomes good. Read all 20 transcripts.

- [ ] Every time Marlow says something an AI would say, add a rule
- [ ] Every time he reveals too much too early, add a gate
- [ ] Build a `PROMPT_CHANGELOG.md` — shows your work (judges love this)
- [ ] Aim for: **no turn over 2 sentences** except Beat 3, and Beat 3 earns its length
- [ ] Record 3 full calls. Listen back at 1x. Cut anything that feels like customer service.

---

## Day 11 — Record the demo video

**Do not leave this to the end.** Video is scored. A great project with a bad video loses to a mediocre project with a great video.

- [ ] Script it first (see DEMO_SCRIPT.md)
- [ ] Screen-record the debug page + phone audio in one take (use a second phone on speaker near your mic, or route audio)
- [ ] Subtitles. Always subtitles — judges often watch muted.
- [ ] Under 3:00. Aim for 2:20.
- [ ] Upload unlisted, then public before deadline.

---

## Day 12 — README, license, polish

- [ ] MIT LICENSE file
- [ ] README: one-line pitch, 20s GIF, architecture diagram, "what we deliberately didn't build" section, setup steps
- [ ] Architecture diagram (draw.io or Excalidraw, 10 min)
- [ ] Make repo public **now** so it's never a last-minute panic
- [ ] `.env.example` with every var documented

---

## Day 13–15 — Buffer

Reserved for: whatever broke. Something will break. It always does.

If nothing breaks, spend it on:
- [ ] A second character voice for the "static" ending (cheap, effective)
- [ ] Ambient sound: faint foghorn under the TTS via `play` message. Test carefully — can hurt clarity.
- [ ] A landing page with the phone number (30 min, big presentation win)

---

## Day 16 — Submit (Jan 20)

- [ ] Devpost submission complete
- [ ] Repo public + license visible
- [ ] Video public
- [ ] Description under word limit
- [ ] **Then stop touching it.** Per the rules, changes after the deadline are disqualifying. Copy the repo if you want to keep building.

---

## Risk Register

| Risk | Likelihood | Mitigation |
|---|---|---|
| Trial account can't call unverified numbers | High | Verify your number Day 0 |
| Conversation Relay addendum not accepted → errors | Medium | Day 0, search Console |
| Voice sounds robotic | Medium | Day 3 is a dedicated craft day; fallback to Google voices |
| LLM rushes the story | High | Per-beat prompt fragments + explicit gates |
| Latency > 1.5s | Medium | Stream tokens; `gpt-4o-mini`; check ngrok region |
| Demo video looks amateur | High | Script + subtitles + one take + debug overlay |
| Scope creep into a dashboard | Certain | The "don't build" list in CONCEPT.md is binding |

---

## First Three Commands

```bash
git init && npm init -y
npm i express ws dotenv twilio openai
# then write server.js — say the word and I'll scaffold it
```
