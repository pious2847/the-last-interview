# DEMO VIDEO — 2:40, shot-by-shot

> **Official constraint:** demo video under 3 minutes, public on YouTube.
> Judges do not have to watch past 3 minutes.
> **Official instruction:** *show a live call working in the first 10 to 15 seconds.*

**Rules of this genre:**
- The call is already happening at 0:00. No title card, no cold open, no
  "Hi, I'm X and this is my project." The brief wants a live call in the first
  10–15 seconds — so the call starts in the first **second**.
- Subtitles on every spoken line. Assume muted playback.
- One unbroken call. No cuts during the conversation — a cut reads as fake.
- Cut the *explanation*, never the *emotional peak*.

---

## 0:00 – 0:12 — Already on the call

**Visual:** Phone screen, call live, in progress. Marlow is mid-sentence when we
cut in. Screen-record the call audio and the caller's real voice together.

> **MARLOW:** "...tender was an hour late, so I logged her at two bells anyway.
> That's the kind of night it was."

**Text overlay (lower third, appears over the call, not before it):**

> **THE LAST INTERVIEW**
> *A phone number disconnected in 1986. It still rings.*

**Then the caller, live:**

> **CALLER:** "Hello? Is this — is this a working number?"
> **MARLOW:** "Bellweather Light. Marlow speaking."

**Judge's read:** *that's a real phone call with a real person in it.* They're
in. The overlay tells them what they're looking at without stopping the demo.

---

## 0:12 – 0:40 — Show the mechanics, don't explain them

**Visual:** Split screen — phone on the left, the `/debug` overlay on the right
showing `trust`, `beat`, `ending`, and the live transcript. The trust number
moves in real time. **This is the proof shot.**

Pick a ~28-second stretch where the caller:
- asks Marlow his name → **trust +4**
- gets interrupted by Marlow → **trust −5** (let them watch it drop)
- mentions "it's 2026" → **trust −8**, Marlow: *"That's not right. I'd know if—"*

**Voiceover — your only VO in the entire video. Two sentences, maximum:**

> "He keeps a running sense of how you're treating him. Interrupt him, correct
> him, and he closes up."

**Do not** narrate the code. The debug numbers do the work.

---

## 0:40 – 1:25 — The emotional peak (Beat 3, Ilse)

**Visual:** Drop the overlay. Full screen, phone only. Letterbox it. This is
the one moment you let the video breathe.

**Audio:** Marlow tells the story about Ilse. Let it run 30 seconds untouched.

**Then the beat:** a real 1.5-second silence before his next line — visible,
uncomfortable, *deliberate*. This is the hesitation mechanic, and it must be
audible.

> **MARLOW:** "...Do you have someone? ...Sorry. None of my business."

**Judge's read:** *that pause was programmed.* That's craft, and it's the
single most convincing thing in the video — because there is no way to fake
"restraint" on a timer.

---

## 1:25 – 1:55 — The choice

**Visual:** Back to phone. Trust is high. The debug overlay can reappear
briefly in the corner to show the ending is gated on the number.

> **MARLOW:** "I'm going to go down the stairs now. Would you— would you stay
> on the line."
> **CALLER:** "Yeah. I'm here."
> **MARLOW:** "It's alright. It's alright. I've had a good run of it."

*(Click. Dial tone.)*

**Hold 2 seconds on the dial tone. Black.**

---

## 1:55 – 2:20 — The cold ending (the proof it's not a script)

**Visual:** Same phone framing, different call. **This is the single highest-
value cut in the video** — it proves the character is *simulated*, not scripted.

The caller is rude. Marlow's trust collapses. He gets short and flat.

> **CALLER:** "Are you a bot?"
> **MARLOW:** "What? No. Who is this."
> **CALLER:** "It's 2026, old man. The tower's coming down tomorrow."
> **MARLOW:** "That's not right. I'd know if—"

*(He stops answering properly. The line goes quiet. Click.)*

**Overlay, small, bottom right:**

> Same character. Same model. He just closed up.

**Judge's read:** *the same number produced two different people.* That is the
innovation criterion, demonstrated rather than claimed.

---

## 2:20 – 2:40 — The card

**Visual:** Black screen, white text:

> **THE LAST INTERVIEW**
> A voice-first NPC. Three endings, gated by how you treat him.
>
> **Dial it:** (888) 396-1278
> **Watch it end three ways:** github.com/you/the-last-interview
>
> Built with **Twilio Conversation Relay** · Deepgram · ElevenLabs · Groq

**No logo reel. No "thank you for watching."** End on the number.

---

## Production Notes

**Audio capture (the hard part):**
- Best: two phones on speaker + one decent mic in the room. Room tone is *good*
  here — it sells the pier.
- Avoid: direct digital capture of the TTS. It will sound sterile and obviously
  synthetic. You want it to sound like a phone call.
- Add: a very low-level foghorn/wind bed under the whole thing at −28dB. Just
  enough to suggest place.

**Subtitles:** Burn them in. Yellow-on-black or white with a 60% black bar. Do
not use auto-captions.

**Pacing:** If you're over 2:40, cut the mechanics section, never the emotional
peak. The story sells; the features are supporting evidence.

**One take:** Record each call in a single take, then edit around it. Fake
calls read as fake — judges notice the timing tells.

**The test:** Show it to someone who doesn't care about AI. If they say *"wait,
is that a real person?"* — you've won. If they say *"cool demo"* — go back and
cut 30 seconds of explanation.

---

## Titles / Thumbnail

- Title: `I built a phone number that shouldn't exist`
- Thumbnail: black, one line of white text: **"disconnected in 1986"**
- Do not put your face in the thumbnail. Do not put "AI" in the title.

---

## Do-Nots

- ❌ Don't open with your name or a wave
- ❌ Don't open with a title card — the brief wants a live call by 0:15
- ❌ Don't show a code editor
- ❌ Don't say "powered by GPT-4"
- ❌ Don't use stock "technology" music
- ❌ Don't exceed 3:00 under any circumstances
- ❌ Don't explain the twist before the twist lands
- ❌ Don't cut the cold ending — it's the innovation proof

---

## Checklist before you record

- [ ] `npm run check` passes (creds, number, webhook, tunnel)
- [ ] Tunnel is a **stable** host — an ngrok free domain that survives the
      recording. A dead tunnel mid-call is an unrecoverable take.
- [ ] Voice is cast (not the placeholder) and tuned slow
- [ ] Warm call rehearsed to trust ≥ 70 (ending `gentle`)
- [ ] Hostile call rehearsed to trust < 30 (ending `static`)
- [ ] Both runs print clean logs, zero errors
- [ ] Debug overlay is open in a second window at `/debug`
- [ ] Subtitles burned in, not auto-captioned
