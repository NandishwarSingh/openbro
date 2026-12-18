import glob
import json
import os
import random
import subprocess
import sys

import numpy as np
from openwakeword.utils import AudioFeatures
from sklearn.linear_model import LogisticRegression
from sklearn.neural_network import MLPClassifier

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DATA = os.path.join(ROOT, "data", "wake")
WORK = os.path.join(DATA, "work")
SR = 16000
WINDOW = 2 * SR
random.seed(7)
np.random.seed(7)
features = AudioFeatures(os.path.join(ROOT, "models/openwakeword/melspectrogram.onnx"), os.path.join(ROOT, "models/openwakeword/embedding_model.onnx"))


def decode(path):
    raw = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", path, "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768


def speech_span(audio):
    frame = SR // 50
    energy = np.array([np.sqrt(np.mean(audio[i : i + frame] ** 2)) for i in range(0, len(audio) - frame, frame)])
    loud = np.where(energy > max(0.02, energy.max() * 0.15))[0]
    if len(loud) == 0:
        return 0, len(audio)
    return max(0, loud[0] * frame - SR // 20), min(len(audio), (loud[-1] + 1) * frame + SR // 20)


def say(text, voice, rate, path):
    if not os.path.exists(path):
        subprocess.run(["say", "-v", voice, "-r", str(rate), "-o", path, "--data-format=LEI16@16000", text], check=True)
    return decode(path)


def voices():
    out = subprocess.run(["say", "-v", "?"], capture_output=True, text=True).stdout.splitlines()
    picked = []
    for line in out:
        name, rest = line[:20].strip(), line[20:]
        if any(code in rest for code in ("en_", "hi_IN")) and "(" not in name and name not in ("Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Wobble", "Good News", "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Zarvox", "Albert", "Fred", "Junior", "Ralph", "Kathy"):
            picked.append(name)
    return sorted(set(picked))


def place(word, noise, end_gap):
    out = noise_window(noise, WINDOW) * random.uniform(0.2, 1.0)
    word = word[-(WINDOW - 1) :]
    end = WINDOW - int(end_gap * SR)
    start = max(0, end - len(word))
    out[start : start + len(word[-(end - start) :])] += word[-(end - start) :]
    return out


def noise_window(noise, length):
    if noise is None or len(noise) <= length:
        return np.zeros(length, dtype=np.float32)
    start = random.randint(0, len(noise) - length - 1)
    return noise[start : start + length].copy()


def augment(word, noise):
    speed = random.uniform(0.9, 1.1)
    stretched = np.interp(np.arange(0, len(word), speed), np.arange(len(word)), word).astype(np.float32)
    gain = random.uniform(0.4, 1.4)
    return np.clip(place(stretched * gain, noise, random.uniform(0.05, 0.35)), -1, 1)


def embed(clips):
    pcm = (np.clip(np.stack(clips), -1, 1) * 32767).astype(np.int16)
    return features.embed_clips(pcm, batch_size=64)


def stream_scores(model, audio):
    scores = []
    hop = 60 * SR
    pad = int(1.4 * SR)
    for start in range(0, len(audio), hop):
        chunk = audio[max(0, start - pad) : start + hop]
        if len(chunk) < WINDOW:
            continue
        chunk = np.pad(chunk, (0, (-len(chunk)) % 1280))
        emb = features.embed_clips((np.clip(chunk, -1, 1)[None] * 32767).astype(np.int16), batch_size=1)[0]
        frames = np.stack([emb[i : i + 16].reshape(-1) for i in range(0, len(emb) - 15)])
        scores.extend(model.predict_proba(frames)[:, 1].tolist())
    return np.array(scores)


def events(scores, threshold, refractory=25, run=1):
    count, last, streak = 0, -refractory, 0
    for i, score in enumerate(scores):
        streak = streak + 1 if score >= threshold else 0
        if streak >= run and i - last >= refractory:
            count += 1
            last = i
    return count


def windows_above(model, audio, threshold):
    found = []
    hop = 60 * SR
    for start in range(0, len(audio), hop):
        chunk = audio[start : start + hop + WINDOW]
        if len(chunk) < WINDOW:
            continue
        chunk = np.pad(chunk, (0, (-len(chunk)) % 1280))
        emb = features.embed_clips((np.clip(chunk, -1, 1)[None] * 32767).astype(np.int16), batch_size=1)[0]
        frames = np.stack([emb[i : i + 16].reshape(-1) for i in range(0, len(emb) - 15)])
        scores = model.predict_proba(frames)[:, 1]
        found.extend(frames[scores >= threshold])
    return found


def main():
    os.makedirs(WORK, exist_ok=True)
    room = [decode(p) for p in sorted(glob.glob(os.path.join(DATA, "room", "*.wav")))]
    room_train, room_test = np.concatenate(room[:7]), np.concatenate(room[7:])
    mine = [decode(p) for p in sorted(glob.glob(os.path.join(DATA, "phrase", "*.wav")))]
    held = [mine[i] for i in range(len(mine)) if i % 3 == 2]
    train_words = [mine[i][slice(*speech_span(mine[i]))] for i in range(len(mine)) if i % 3 != 2]
    talk = [decode(p) for p in sorted(glob.glob(os.path.join(ROOT, "recordings", "*.wav")))]
    talk_train, talk_test = talk[: len(talk) // 2], talk[len(talk) // 2 :]

    names = voices()
    print(f"{len(mine)} clips ({len(held)} held out), {len(names)} system voices", flush=True)
    synthetic = []
    for voice in names:
        for text in ("OpenBro", "Open Bro"):
            for rate in (160, 200):
                audio = say(text, voice, rate, os.path.join(WORK, f"pos-{voice}-{text.replace(' ', '_')}-{rate}.wav"))
                synthetic.append(audio[slice(*speech_span(audio))])
    misses = ["bro", "oh bro", "hello bro", "open", "open it", "open the browser", "broken", "open road", "hope bro", "okay bro", "open book", "brother", "over", "Oberoi"]
    near = [say(text, voice, 180, os.path.join(WORK, f"neg-{voice}-{text.replace(' ', '_')}.wav")) for voice in names for text in misses]

    words = open("/usr/share/dict/words").read().split()
    def babble(seed, count):
        rng = random.Random(seed)
        out = []
        for i in range(count):
            voice = names[i % len(names)]
            text = " ".join(rng.choice(words) for _ in range(40))
            out.append(say(text, voice, rng.choice([170, 200, 230]), os.path.join(WORK, f"babble-{seed}-{i}.wav")))
        return out
    babble_train = babble(1, 400)
    babble_test = babble(2, 520)

    positives = [augment(w, room_train) for w in train_words for _ in range(25)]
    positives += [augment(w, room_train) for w in synthetic for _ in range(3)]
    negative_sources = [room_train] + talk_train + near + babble_train
    negatives = []
    for source in negative_sources:
        for _ in range(max(1, len(source) // SR)):
            negatives.append(noise_window(source, WINDOW) if len(source) > WINDOW else np.pad(source, (WINDOW - len(source), 0)))
    negatives += [place(n[slice(*speech_span(n))], room_train, random.uniform(0.05, 0.35)) for n in near for _ in range(4)]
    print(f"{len(positives)} positive and {len(negatives)} negative training windows", flush=True)

    x = np.concatenate([embed(positives).reshape(len(positives), -1), embed(negatives).reshape(len(negatives), -1)])
    y = np.array([1] * len(positives) + [0] * len(negatives))
    models = {
        "logistic": LogisticRegression(max_iter=4000, class_weight="balanced"),
        "mlp": MLPClassifier(hidden_layer_sizes=(64,), alpha=1e-3, max_iter=400, random_state=7),
    }
    mining = np.concatenate([room_train] + talk_train + babble_train)
    for model in models.values():
        model.fit(x, y)
        for attempt in range(2):
            hard = windows_above(model, mining, 0.5)
            print(f"{type(model).__name__} round {attempt + 1}: {len(hard)} hard negatives", flush=True)
            if not hard:
                break
            hard = np.stack(hard)
            x = np.concatenate([x, hard, hard])
            y = np.concatenate([y, np.zeros(2 * len(hard), dtype=int)])
            model.fit(x, y)

    silence = lambda seconds: noise_window(room_test, int(seconds * SR))
    held_streams = [np.concatenate([silence(1.0), clip, silence(1.0)]) for clip in held]
    sources = {"room": room_test, "myVoice": np.concatenate(talk_test), "otherSpeech": np.concatenate(babble_test)}
    hours = sum(len(a) for a in sources.values()) / SR / 3600
    report = {"heldOut": len(held), "negativeHours": round(hours, 2), "sourceMinutes": {k: round(len(a) / SR / 60, 1) for k, a in sources.items()}, "models": {}}
    for name, model in models.items():
        held_runs = [stream_scores(model, s) for s in held_streams]
        neg = {k: stream_scores(model, a) for k, a in sources.items()}
        rows = []
        for threshold in (0.9, 0.95, 0.98, 0.99, 0.995, 0.999):
            for run in (1, 2):
                by_source = {k: events(v, threshold, run=run) for k, v in neg.items()}
                woke = int(sum(events(r, threshold, run=run) > 0 for r in held_runs))
                total = sum(by_source.values())
                rows.append({"threshold": threshold, "run": run, "woke": woke, "falseWakes": total, "falsePerHour": round(total / hours, 2), "bySource": by_source})
        report["models"][name] = rows
        for row in rows:
            print(name, json.dumps(row), flush=True)
    best_name, best_row, best_key = None, None, None
    for name, rows in report["models"].items():
        for row in rows:
            key = (row["woke"] >= len(held) - 1 and row["falsePerHour"] <= 0.5, row["falsePerHour"] <= 0.5, row["woke"], -row["falseWakes"])
            if best_key is None or key > best_key:
                best_name, best_row, best_key = name, row, key
    best_threshold = best_row["threshold"]
    report["chosen"] = {"model": best_name, **best_row}
    chosen = models[best_name]
    if best_name == "logistic":
        weights = {"kind": "logistic", "coef": chosen.coef_[0].round(6).tolist(), "intercept": float(chosen.intercept_[0])}
    else:
        weights = {"kind": "mlp", "layers": [{"w": w.round(6).tolist(), "b": b.round(6).tolist()} for w, b in zip(chosen.coefs_, chosen.intercepts_)]}
    weights["threshold"] = best_threshold
    weights["run"] = best_row["run"]
    with open(os.path.join(DATA, "model.json"), "w") as f:
        json.dump(weights, f)
    with open(os.path.join(DATA, "report.json"), "w") as f:
        json.dump(report, f, indent=1)
    print(json.dumps(report["chosen"]))


if __name__ == "__main__":
    sys.exit(main())
