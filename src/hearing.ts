export type Hear = (audio: Blob) => Promise<string>;

export function createScribe(apiKey: string): Hear {
  return async function hear(audio) {
    const form = new FormData();
    form.append("model_id", "scribe_v2");
    form.append("language_code", "hin");
    form.append("tag_audio_events", "false");
    form.append("file", audio, "turn.wav");
    const response = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": apiKey },
      body: form,
      signal: AbortSignal.timeout(8_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || typeof body?.text !== "string") throw new Error(`scribe ${response.status} ${JSON.stringify(body).slice(0, 300)}`);
    return body.text;
  };
}

export function createWhisper(url: string): Hear {
  return async function hear(audio) {
    const form = new FormData();
    form.append("file", audio, "turn.wav");
    form.append("response_format", "json");
    const response = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(15_000) });
    const body = await response.json().catch(() => null);
    if (!response.ok || typeof body?.text !== "string") throw new Error(`whisper ${response.status} ${JSON.stringify(body)}`);
    return body.text;
  };
}

export function withBackup(primary: Hear, backup: Hear): Hear {
  return async function hear(audio) {
    try {
      return await primary(audio);
    } catch (error) {
      console.error("hearing fell back:", error instanceof Error ? error.message : error);
      return backup(audio);
    }
  };
}
