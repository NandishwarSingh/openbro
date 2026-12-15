const SIDDHU = "oPM3trUCF4e0vTcsrMQr";
const VOICE_SETTINGS = { stability: 0.4, similarity_boost: 0.8, style: 0.4, speed: 1.1 };

export function createVoice(apiKey: string) {
  return async function speak(text: string) {
    const upstream = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${SIDDHU}/stream?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { "xi-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: "eleven_flash_v2_5", language_code: "hi", voice_settings: VOICE_SETTINGS }),
    });
    if (!upstream.ok || !upstream.body) {
      console.error("elevenlabs", upstream.status, await upstream.text());
      return new Response("Voice service failed", { status: 502 });
    }
    return new Response(upstream.body, { headers: { "content-type": "audio/mpeg" } });
  };
}
