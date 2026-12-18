# OpenBro

An assistant that lives on my Mac. I chat with it from my phone like it's a WhatsApp contact (text, voice notes, photos, PDFs) in Hindi, English or both, and at the laptop I just talk to it. It works on the Mac: files, apps, notes and reminders, college stuff, WhatsApp.

Early days. Right now it talks: the Mac hears me with ElevenLabs Scribe (Whisper on the Mac if that fails), Claude answers through my Claude Code login, and ElevenLabs says the answer. The chat, the wake word and the actual Mac work are being built. See [DESIGN.md](DESIGN.md) for the idea and [PLAN.md](PLAN.md) for where it's going.

## Run

Needs Bun, Claude Code (logged in), whisper.cpp (`brew install whisper-cpp`), Tailscale, and two Keychain items: `openbro/token` (the token the phone sends) and `openbro/elevenlabs` (an ElevenLabs API key). Put the Whisper model at `models/ggml-large-v3-q5_0.bin` (from huggingface.co/ggerganov/whisper.cpp).

    bin/start

`bin/send-file <file> [message]` sends a file from the Mac into the chat.

`bin/install` keeps it running from login, and turns Tailscale back on when it drops. `bin/install remove` undoes that. The log, with what was said, is in `~/Library/Logs/openbro.log`.

The service listens on the Mac's Tailscale address. My VPS serves it over HTTPS at openbro.nandishwarsingh.com with Caddy, proxying to that address over Tailscale. On the iPhone, open that address in Safari, then Share, Add to Home Screen. To set up Face ID on a new device, run `bin/pair` on the Mac and type the 8-digit code it prints; after that, signing in is just Face ID. The chat history lives in `data/openbro.db` on the Mac.

Icons are from Remix Icon (Apache 2.0) and the font is Atkinson Hyperlegible Next (OFL, see `web/fonts/OFL.txt`).

## Test

    bun test
