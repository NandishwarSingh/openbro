export const TARGET_RATE = 16000;

export function rms(samples) {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

export class Downsampler {
  constructor(rate) {
    this.ratio = rate / TARGET_RATE;
    this.cutoff = 0.9 / this.ratio;
    this.half = Math.ceil(8 * this.ratio);
    this.input = new Float32Array(0);
    this.start = 0;
    this.next = 0;
  }

  push(samples) {
    const joined = new Float32Array(this.input.length + samples.length);
    joined.set(this.input);
    joined.set(samples, this.input.length);
    this.input = joined;
    return this.drain(false);
  }

  flush() {
    return this.drain(true);
  }

  drain(final) {
    const end = this.start + this.input.length;
    const out = [];
    for (;;) {
      const center = this.next * this.ratio;
      if (final ? this.next >= Math.floor(end / this.ratio) : center + this.half >= end) break;
      out.push(this.filter(center, end));
      this.next += 1;
    }
    const keep = Math.max(this.start, Math.ceil(this.next * this.ratio - this.half));
    this.input = this.input.slice(keep - this.start);
    this.start = keep;
    return Float32Array.from(out);
  }

  filter(center, end) {
    let sum = 0;
    let weight = 0;
    const last = Math.min(end - 1, Math.floor(center + this.half));
    for (let j = Math.max(0, Math.ceil(center - this.half)); j <= last; j++) {
      const x = j - center;
      const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / (this.half + 1));
      const tap = (x === 0 ? this.cutoff : Math.sin(Math.PI * this.cutoff * x) / (Math.PI * x)) * window;
      sum += this.input[j - this.start] * tap;
      weight += tap;
    }
    return weight ? sum / weight : 0;
  }
}

export function toPcm16(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clipped = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = clipped < 0 ? clipped * 0x8000 : clipped * 0x7fff;
  }
  return pcm;
}

export function splitReply(data) {
  const length = new DataView(data).getUint32(0);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)));
  return { header, audio: data.slice(4 + length) };
}
