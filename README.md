# OpenBro

A voice assistant that lives in my headphones. I talk to it in Hinglish through my iPhone and it does stuff on the phone and my Mac: calls, notes, finding files, mail, WhatsApp, college portal stuff. It can also catch me whispering.

Early days. Right now the Mac side answers a turn by speaking back what it heard. See [DESIGN.md](DESIGN.md) for the idea and [PLAN.md](PLAN.md) for where it's going.

## Run

Needs Bun, Tailscale, and two Keychain items: `openbro/token` (the token the phone sends) and `openbro/elevenlabs` (an ElevenLabs API key).

    bin/start

It listens only on the Mac's Tailscale address, port 7700.

## Test

    bun test
