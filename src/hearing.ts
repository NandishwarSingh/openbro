export function createHearing(url: string) {
  return async function hear(audio: Blob) {
    const form = new FormData();
    form.append("file", audio, "turn.wav");
    form.append("response_format", "json");
    const response = await fetch(url, { method: "POST", body: form, signal: AbortSignal.timeout(15_000) });
    const body = await response.json().catch(() => null);
    if (!response.ok || typeof body?.text !== "string") throw new Error(`whisper ${response.status} ${JSON.stringify(body)}`);
    return body.text as string;
  };
}
