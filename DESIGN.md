# OpenBro: design

An assistant that lives on my Mac. I talk to it in Hindi, English or a mix of both: from my phone through a chat that works like WhatsApp (text, voice notes, photos, videos, PDFs), and at the laptop out loud, with a wake word. It's one conversation in both places.

Written 2026-12-18. This replaces the first design (a voice assistant in my headphones, run through the iPhone), which is in git history.

## 1. Why the switch

The headphone version worked, but only with the phone unlocked and the app open. iOS gives the headphone button's long press to Siri, and in class the background noise meant it never knew when I'd stopped talking. What I actually want is the Mac doing the work, a chat on my phone for when I'm away from it, and voice when I'm at the desk.

## 2. Phone: a chat like WhatsApp

- The OpenBro web app, installed on the iPhone home screen.
- I type, or hold the mic to record a voice note, let go to send, slide left to cancel.
- I can send photos, videos, PDFs and other files, and ask about them:
  - photos and screenshots: Claude looks at them directly (HEIC converted on the Mac first)
  - PDFs: Claude reads them, scanned pages too
  - videos: Claude can't watch video, so the Mac pulls out frames and Scribe writes down the audio, and Claude reads both
  - Word, Excel, PowerPoint: turned into text on the Mac first
- Replies match what I sent: a voice note gets a voice note back (Siddhu voice) with its text under it, a typed message gets text.
- Each reply quotes the message it answers. My messages show small marks for heard, working and done. Icons, not emojis.
- OpenBro can send me images, videos and files from the Mac, shown in the chat.
- A push notification for every reply, the same way my timetable app does it.
- Face ID login with a passkey. No pasted token.
- The phone reaches the Mac through my VPS. When the Mac is asleep, the app says "laptop is asleep" within 3 s and the message isn't sent. I send it again later.

## 3. Laptop: voice with a wake word

- The same web app at the same address, added to the Dock, so it's one history. Passkeys sync through iCloud Keychain, so the Mac signs in with Touch ID using the passkey made on the phone.
- Click the mic to start talking, click again to send. The reply comes back as a voice note and plays by itself on the laptop (not on the phone). Holding the mic works too.
- While it's open it listens for the wake word. The audio stays on the Mac until it hears it; nothing goes to ElevenLabs before that. The orange mic dot stays on.
- After the wake word it records until I stop talking (quiet detection works at a desk, unlike in class), with a 30 s cap. Clicking the window starts or ends a turn too.
- It answers out loud and the turn shows up in the chat.
- Things to check first: whether a Dock web app keeps hearing the mic when it's behind other windows (Safari and Chrome), and which wake word engine catches my voice best (openWakeWord trained on my phrase, or Porcupine).
- Speed target: median 3 s or less from when I stop talking to the reply starting. The phone version measured 2.94 s.

## 4. Brain and access

- Claude through my Claude Code login: headless `claude -p`, Opus 5.5, kept warm with a spare process, low effort for chat.
- Full access. It gets Claude Code's tools with no permission prompts, so it can run commands, change files and drive apps with AppleScript.
- One exception: any message going out under my name (WhatsApp, later Instagram and mail) shows me the text and waits for "haan bhej".
- Guardrails that don't ask anything:
  - Face ID login, so only I can talk to it
  - an activity list in the app with every command it ran and every file it changed
  - a block list enforced by a hook: reading Keychain passwords, sudo, erasing disks, deleting my home folder
- The real risk is text from other people. A WhatsApp message, PDF, mail or web page can carry hidden instructions. The prompt tells it to treat that text as data, but that's not a guarantee; the block list and "haan bhej" are the backstops.

## 5. What it does, in order

| Ability | How |
|---|---|
| Files | Find with Spotlight (mdfind), open, read, send to my phone |
| Control the Mac | Open apps and links, volume, brightness, lock, battery, screenshots ("look at my screen"), terminal commands |
| Notes and reminders | Apple Notes and Reminders through AppleScript, so iCloud buzzes my phone on time even when the Mac is asleep |
| College | Timetable from my timetable app's schedule.json; VTOP attendance and deadlines with one login a day, after checking its captcha and VIT's rules |
| WhatsApp | Read the messages the WhatsApp Mac app already keeps; send by opening the chat in that app, filling the text and pressing send after "haan bhej". No unofficial WhatsApp clients: they can get my number banned |

Later: mail, Instagram DMs, calls (the Mac can dial through the iPhone).
Out for good: AI talking on calls for me.

## 6. Pieces

```
iPhone web app --HTTPS--> VPS (Caddy) --Tailscale--> Mac: Bun service
Laptop web app (Dock) --HTTPS--> same address, same path

Bun service: chat history (SQLite), hearing (ElevenLabs Scribe v2, whisper.cpp large-v3 as backup),
brain (claude -p, warm), voice (ElevenLabs Flash v2.5), Web Push, passkey login
```

Kept from the headphone version: the Bun service, the VPS route, Scribe with the Whisper backup, the warm Claude brain, the Siddhu voice, and the launch agents that start it at login and turn Tailscale back on.

## 7. Costs

Everything runs on things I already pay for: my Claude Code subscription, my ElevenLabs subscription (its credits are shared with my reels; Scribe and voice-note replies use them), and my VPS. No new monthly cost.
