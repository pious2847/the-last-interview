# Devpost Submission — The Last Interview

> Paste-ready text for the Twilio Voice AI Hackathon submission form.
> Track 2: The Voice-First NPC.
>
> The form has these fields (from the brief's "What to Submit"):
> 1. A text description — what does your agent do, who is it for, how does it use Twilio?
> 2. Public code repository on GitHub / GitLab / Bitbucket with an open source license
>    (the license must show at the top of the repo page)
> 3. Demo video under 3 minutes, public on YouTube
> 4. Testing access & phone number — so judges can dial in, OR a hosted trigger/link
>    to initiate an outbound call (+ login credentials if behind a login wall)
> 5. [OPTIONAL] Architecture write-up

---

## 1. Project name

```
THE LAST INTERVIEW
```

**Tagline / one-liner (use this as the GitHub repo description too):**

```
A voice-first NPC you reach by dialing a number that was disconnected in 1986.
It still rings.
```

**GitHub repo description (≤350 chars):**

```
A voice-first NPC on Twilio Conversation Relay. Marlow Finch, 71, night keeper of a
lighthouse that comes down tomorrow. He believes it's 1986. The server owns a
deterministic trust score the LLM can't override — correct him or keep interrupting
and he closes up. Three endings, gated on how you treat him. Dial it.
```

**Do not put** "AI", "voice agent", "chatbot", or "bot" in the repo name or
description. Track 2 is judged as character work; if the listing reads like a
Track 1 utility, a judge may score it as one.

---

## 2. Text description — paste this

> **What it does**
>
> THE LAST INTERVIEW is a voice-first NPC. You dial a number that was disconnected
> in 1986 — it still rings, and Marlow Finch, 71, night keeper of the Bellweather
> Pier lighthouse, picks up. He believes it is 1986. He doesn't know the county
> tears the tower down tomorrow.
>
> He's had one call before the crew arrives. He doesn't know why he dialed you.
> He suspects you're the last person he'll speak to, and he wants to know whether
> you're real — and whether it's alright to stop.
>
> **Who it's for**
>
> Callers who are alone at 2am and want a conversation, not a task. Every voice
> agent in production is optimised to be *useful*: it takes a booking, resets a
> password, routes a ticket, and ends the call quickly. This one is optimised to
> be *worth calling back* — and that's a genuinely harder problem. To do it, the
> agent has to be a person rather than a function: he has a point of view, he
> disagrees with you, he pauses before the hard things, and he can hang up on you.
>
> **How it works**
>
> The call is scored in real time by the server, not the model. A deterministic
> trust score (0–100) is computed from regex-matched signals: asking him his name
> asking if he's alright is +6, interrupting him twice in a minute is −5,
> correcting the year is −8 (−2 after the first time), and telling him he's a bot
> is −10. The model never sets or sees the score — models are too generous to be
> trusted with the drama. Trust gates three endings and changes how he speaks:
> guarded, he answers briefly and asks nothing; open, he volunteers memories
> unprompted.
>
> He also keeps a logbook. Concrete facts you volunteer are extracted into it and
> re-injected into later turns, so ten minutes in he can reference your father
> back to you. That's what separates an NPC from a chatbot in a costume.
>
> **How Twilio powers it**
>
> Twilio Conversation Relay owns the entire voice plane: Deepgram streams your
> speech in as `prompt` frames, ElevenLabs speaks Marlow's replies back out, and
> Twilio handles turn-taking plus barge-in — with `interruptible="speech"` it
> emits `interrupt` frames the moment you talk over him, and Marlow *notices*.
> Our server owns the dramaturgy instead: the trust score, the five-beat story
> state machine, deliberate hesitation (700–1100ms of real silence before
> emotionally loaded replies), and sentence-batched streaming so he speaks in
> phrases rather than word-chunks. Because Relay handles audio, the server can
> delay the first token to simulate a breath, abort an in-flight reply the
> instant you barge in, and guarantee the call never ends in dead air.
>
> **Three endings, one phone number**
>
> Warm him up and he goes down the stairs asking you to stay on the line. Interrupt
> him and correct the year and he closes up, answers in flat half-sentences, and
> eventually decides you're a wrong number. Same character, same model, same
> number — two completely different people. That's the demo.
>
> **Stack:** Twilio Conversation Relay · Deepgram STT · ElevenLabs TTS · Groq
> (with Gemini/OpenAI failover hooks; only the Groq key is configured) · Node.js + ws

---

## 3. Repository

```
https://github.com/pious2847/the-last-interview
```

**Requirements checklist:**

- [x] Public (not private)
- [x] `LICENSE` file at the repo root with the real copyright name — GitHub
      renders the license badge at the top of the repo page, and the brief
      requires the license to be visible there. Verified: the sidebar shows
      **MIT license**.
- [x] `README.md` renders correctly on GitHub
- [x] `.env` is **not** committed — verified on GitHub (only `.env.example`)
- [x] No `ngrok.yml` committed (contains the authtoken)
- [x] `docs/ARCHITECTURE.md` is the optional write-up, linked from the README

**Suggested repo description:** see §1.

**Suggested repo topics:** `twilio`, `conversation-relay`, `voice-ai`,
`twilio-hackathon`, `npc`, `groq`, `elevenlabs`, `deepgram`

---

## 4. Demo video

```
https://www.youtube.com/watch?v=<your-video-id>
```

**Requirements checklist:**

- [ ] Under 3 minutes (target 2:40)
- [ ] **Public** on YouTube, not unlisted — "public on YouTube" is the brief's
      wording; unlisted won't be viewable by judges who don't click through
      from the submission page
- [ ] A live call working in the first 10–15 seconds — no title card, no
      cold open, no "Hi, I'm X"
- [ ] Subtitles burned in on every spoken line
- [ ] Shows **two** endings (warm + cold) from the same number — this is the
      proof that the character is simulated rather than scripted
- [ ] Shows the `/debug` overlay with the trust number moving
- [ ] The dialable phone number appears on the end card
- [ ] No code editor on screen, no "thank you for watching", no stock
      technology music

**Shot-by-shot plan:** `docs/DEMO_SCRIPT.md`

**Title:** `I built a phone number that shouldn't exist`

**Thumbnail:** black background, one line of white text — **"disconnected in 1986"**

---

## 5. Testing access & phone number

> The brief: *"Provide the phone number used in your project so judges can dial
> in, or a hosted trigger/link to initiate an outbound call (plus login
> credentials if your app is behind a login wall)."*

```
Phone number: (888) 396-1278

Hosted trigger (fallback if the number cannot be reached):
https://wbapp-q91eigu56nlu43vkvqhisj.apps.workbuddy.host/?sharecode=GPULGM3LIE
```

> ⚠️ **BLOCKER — must be fixed before submitting.**
>
> The number `+18883961278` is on a **Twilio trial account**. Your own verified
> phone can dial in for testing, but a judge's unverified number cannot reach
> it, so a judge dialing it will hear nothing. Two ways to fix:
>
> 1. **Upgrade the account** (adds a card) — simplest, and the number keeps
>    working. Then verify by calling from a phone that isn't on the account.
> 2. **Buy the number** ($1.15/month) — but a trial account still can't
>    receive external calls without upgrading.
>
> Either way: **test by dialing from an external phone before you submit.**
> This is the one submission item that fails silently and fatally.
>
> **Hosting is done.** The service is deployed permanently and the Twilio
> webhook points at it. The share code is carried through the TwiML WebSocket
> URL by the server, so Relay can connect. The old ngrok domain is no longer
> used for calls.
>
> This does NOT fix the trial-account blocker: a hosted URL only helps if the
> brief's "hosted trigger" option is accepted. Upgrade Twilio anyway.

### Account status — verified in the console on 2026-12-14

- **Twilio billing type: Trial.** Balance $8.82; current month spend $2.61.
  The console states calls can only be made to **verified phone numbers**. One
  verified caller ID exists: `+233 59 988 0977`. A judge's number is not on
  that list, so inbound calls from judges will not connect until the account
  is upgraded.
- **Upgrade needs you.** The flow asks for a valid ID, personal/business
  details, Tax ID and a credit card. It cannot be completed from the code
  side. Once upgraded, dial `(888) 396-1278` from an unregistered phone to
  confirm inbound works.
- **Hackathon credit: approved, not redeemed.** Devpost Credits first asked
  for Didit identity verification (profile name must match the government ID
  exactly, 3 attempts), then sent a $25 USD promo code on 2026-12-11. The code
  is in that email; it expires **2027-01-25 at 5pm PT**. The redemption tab
  ("Add more funds → Redeem promo code") is not available on a trial account,
  so redeem it after upgrading.
- **Toll-free verification: in progress.** Twilio received the request for
  `+18883961278` on 2026-12-09 and says review takes up to 7 days (≈2026-12-16).
  The email explicitly says **no further action is required**; a result email
  will arrive. It governs SMS/MMS on the number, not the inbound voice path.
- **No rejection email exists** in the inbox as of 2026-12-14.

---

## 6. Architecture write-up (optional)

```
docs/ARCHITECTURE.md
```

Covers: the division of labour between Twilio and our server, the full path of
one turn (7 steps), the session lifecycle and reconnect behaviour, the
resilience table (provider failover, stall watchdog, silence watchdog, the
`committed` flag), the configuration reference, and why Conversation Relay was
chosen over Agent Connect / Media Streams / SIP Trunking.

If you want to submit it as a separate document, it's already written as a
standalone doc — paste it as-is or convert to PDF and link it.

---

## 7. Pre-submission checklist

**Content**
- [ ] Project name: `THE LAST INTERVIEW`
- [ ] Description pasted from §2, edited to your voice (write it in first
      person, not the template's third — judges can smell a template)
- [ ] Video under 3 min, public, live call by 0:15, two endings shown
- [ ] Phone number provided and **proven answerable from an external phone**
- [ ] Repo is public, license visible at top, no secrets committed

**Security — do not skip**
- [ ] Rotate the Twilio auth token (it has been in logs and transcripts)
- [ ] Rotate the Groq API key (same reason)
- [ ] Remove/rotate the OpenAI key that appears in the transcript
- [ ] Double-check `.env`, `ngrok.yml`, and any `transcripts/` are not pushed

**Tech**
- [ ] `npm run check` passes
- [ ] Voice is cast and tuned (not the placeholder voice id)
- [ ] Server deployed to a permanent host; webhook points at it
- [ ] Both scripted paths still pass: warm → `gentle`, hostile → `static`
- [ ] Debug overlay works at `/debug`

**Judging criteria (self-score before you hit submit)**
- [ ] Technological Implementation — Relay, real-time speech, interruptions,
      latency, non-trivial working code, AI model integrated
- [ ] Design — natural call, clear turn-taking, fitting voice, graceful errors
- [ ] Potential Impact — the "memorable experience people want to call back"
      clause, demonstrated by two different outcomes
- [ ] Innovation — clearly beyond a support bot or a basic chatbot on a line
- [ ] Presentation — live call end to end, explains what/who/how, easy to follow
