# OpenBro

A voice assistant that lives in my headphones. I talk to it in Hinglish through my iPhone and it does stuff on the phone and my Mac: calls, notes, finding files, mail, WhatsApp, college portal stuff. It can also catch me whispering.

Early days. Right now it talks: the Mac hears a turn with ElevenLabs Scribe (Whisper on the Mac if that fails), Claude answers through my Claude Code login, and ElevenLabs says the answer. It can't do anything on the phone or the Mac yet. See [DESIGN.md](DESIGN.md) for the idea and [PLAN.md](PLAN.md) for where it's going.

## Run

Needs Bun, Claude Code (logged in), whisper.cpp (`brew install whisper-cpp`), Tailscale with HTTPS turned on for the tailnet, and two Keychain items: `openbro/token` (the token the phone sends) and `openbro/elevenlabs` (an ElevenLabs API key). Put the Whisper model at `models/ggml-large-v3-q5_0.bin` (from huggingface.co/ggerganov/whisper.cpp).

    bin/start

`bin/install` keeps it running from login, and turns Tailscale back on when it drops. `bin/install remove` undoes that. The log, with what was said, is in `~/Library/Logs/openbro.log`.

The service listens only on the Mac's Tailscale address. My VPS serves it over HTTPS at openbro.nandishwarsingh.com with Caddy, proxying to that address over Tailscale; the phone needs HTTPS for the mic, and the VPS is closer to the Mac than Tailscale's relays. On the iPhone, open that address in Safari, then Share, Add to Home Screen, and paste the token once inside the app.

## Test

    bun test
