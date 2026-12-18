const CHUNK = 1280;
const MEL_CONTEXT = 480;
const MEL_BINS = 32;
const MEL_WINDOW = 76;
const FEATURE_SIZE = 96;
const FEATURE_WINDOW = 16;

export async function loadWakeWord(ort, { melspectrogram, embedding, model }) {
  const [mel, emb] = await Promise.all([ort.InferenceSession.create(melspectrogram), ort.InferenceSession.create(embedding)]);
  return new WakeWord(ort, mel, emb, model);
}

export class WakeWord {
  constructor(ort, mel, emb, model) {
    this.ort = ort;
    this.mel = mel;
    this.emb = emb;
    this.model = model;
    this.threshold = model.threshold ?? 0.95;
    this.reset();
  }

  reset() {
    this.queue = new Float32Array(0);
    this.raw = new Float32Array(0);
    this.mels = [];
    this.features = [];
  }

  async push(samples) {
    const joined = new Float32Array(this.queue.length + samples.length);
    joined.set(this.queue);
    joined.set(samples, this.queue.length);
    this.queue = joined;
    const scores = [];
    while (this.queue.length >= CHUNK) {
      const chunk = this.queue.subarray(0, CHUNK);
      scores.push(await this.step(chunk));
      this.queue = this.queue.slice(CHUNK);
    }
    return scores;
  }

  async step(chunk) {
    const raw = new Float32Array(Math.min(this.raw.length + CHUNK, CHUNK + MEL_CONTEXT));
    const keep = raw.length - CHUNK;
    raw.set(this.raw.subarray(this.raw.length - keep));
    for (let i = 0; i < CHUNK; i++) raw[keep + i] = Math.trunc(Math.max(-1, Math.min(1, chunk[i])) * 32767);
    this.raw = raw;
    const melOut = await this.mel.run({ [this.mel.inputNames[0]]: new this.ort.Tensor("float32", raw, [1, raw.length]) });
    const spec = melOut[this.mel.outputNames[0]].data;
    for (let f = 0; f + MEL_BINS <= spec.length; f += MEL_BINS) {
      const frame = new Float32Array(MEL_BINS);
      for (let b = 0; b < MEL_BINS; b++) frame[b] = spec[f + b] / 10 + 2;
      this.mels.push(frame);
    }
    if (this.mels.length > MEL_WINDOW + 16) this.mels.splice(0, this.mels.length - MEL_WINDOW - 16);
    if (this.mels.length < MEL_WINDOW) return 0;
    const window = new Float32Array(MEL_WINDOW * MEL_BINS);
    this.mels.slice(-MEL_WINDOW).forEach((frame, i) => window.set(frame, i * MEL_BINS));
    const embOut = await this.emb.run({ [this.emb.inputNames[0]]: new this.ort.Tensor("float32", window, [1, MEL_WINDOW, MEL_BINS, 1]) });
    this.features.push(Float32Array.from(embOut[this.emb.outputNames[0]].data.slice(0, FEATURE_SIZE)));
    if (this.features.length > FEATURE_WINDOW) this.features.shift();
    if (this.features.length < FEATURE_WINDOW) return 0;
    const input = new Float32Array(FEATURE_WINDOW * FEATURE_SIZE);
    this.features.forEach((feature, i) => input.set(feature, i * FEATURE_SIZE));
    return score(this.model, input);
  }
}

export function score(model, input) {
  if (model.kind === "logistic") {
    let z = model.intercept;
    for (let i = 0; i < input.length; i++) z += model.coef[i] * input[i];
    return 1 / (1 + Math.exp(-z));
  }
  let x = input;
  model.layers.forEach((layer, index) => {
    const out = Float32Array.from(layer.b);
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      if (xi === 0) continue;
      const row = layer.w[i];
      for (let j = 0; j < out.length; j++) out[j] += xi * row[j];
    }
    if (index < model.layers.length - 1) for (let j = 0; j < out.length; j++) out[j] = Math.max(0, out[j]);
    x = out;
  });
  return 1 / (1 + Math.exp(-x[0]));
}
