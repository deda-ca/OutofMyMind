import fs from 'node:fs';
import * as ort from 'onnxruntime-node';

// Voiceprints (docs/hands-free.md, Voiceprints): 512 numbers from a few seconds of speech, close for two clips of one
// person whatever they say. 3D-Speaker CAM++ on ONNX Runtime, fed Kaldi-style log-mel features computed here. Ported from
// Jarvis v1 (apps/server/src/speaker), where it was measured at 0.1% equal error rate on LibriSpeech
// (docs/speaker-model-eval.md in v1); sherpa-onnx's own features gave wrong voiceprints on this machine.

export const VOICEPRINT_RATE = 16_000;
/** Shorter than this, the model has too little to go on. */
export const MIN_VOICEPRINT_SECONDS = 0.5;

const WIN = 400; // 25 ms
const HOP = 160; // 10 ms
const NFFT = 512;
const NMEL = 80;

/** The model file's name, in the data folder's `system/models` (`npm run fetch-models`). 3D-Speaker CAM++ (VoxCeleb, English, Apache-2.0). */
export const VOICEPRINT_MODEL = '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx';
/** Its SHA-256, as sherpa-onnx publishes it. */
export const VOICEPRINT_SHA256 = '357a834f702b80161e5b981182c038e18553c1f2ca752ed6cec2052365d4129b';

/** In-place iterative radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array): void {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) {
            [re[i], re[j]] = [re[j]!, re[i]!];
            [im[i], im[j]] = [im[j]!, im[i]!];
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const angle = (-2 * Math.PI) / len;
        const half = len >> 1;
        for (let i = 0; i < n; i += len) {
            for (let k = 0; k < half; k++) {
                const wr = Math.cos(angle * k);
                const wi = Math.sin(angle * k);
                const a = i + k;
                const b = a + half;
                const xr = re[b]! * wr - im[b]! * wi;
                const xi = re[b]! * wi + im[b]! * wr;
                re[b] = re[a]! - xr;
                im[b] = im[a]! - xi;
                re[a] = re[a]! + xr;
                im[a] = im[a]! + xi;
            }
        }
    }
}

const kaldiMel = (hz: number) => 1127 * Math.log(1 + hz / 700);

/** Kaldi's mel banks: triangles in mel space, 20 Hz to Nyquist, not normalised. */
const BANKS: Float64Array[] = (() => {
    const low = kaldiMel(20);
    const high = kaldiMel(VOICEPRINT_RATE / 2);
    const delta = (high - low) / (NMEL + 1);
    return Array.from({ length: NMEL }, (_, m) => {
        const left = low + m * delta;
        const center = left + delta;
        const right = center + delta;
        return Float64Array.from({ length: NFFT / 2 + 1 }, (_, k) => {
            const mel = kaldiMel((k * VOICEPRINT_RATE) / NFFT);
            if (mel <= left || mel >= right) return 0;
            return mel <= center ? (mel - left) / (center - left) : (right - mel) / (right - center);
        });
    });
})();

const POVEY = Float64Array.from({ length: WIN }, (_, i) => Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)), 0.85));

/**
 * Kaldi-compatible log-mel filterbank (torchaudio's kaldi.fbank defaults: povey window, DC removal, pre-emphasis 0.97,
 * snip edges, no dither), then the mean over the clip taken off each band, as 3D-Speaker does. `samples` from -1 to 1.
 */
export function kaldiFbank(samples: Float32Array): { data: Float32Array; frames: number } {
    const frames = samples.length < WIN ? 0 : 1 + Math.floor((samples.length - WIN) / HOP);
    const data = new Float32Array(frames * NMEL);
    const frame = new Float64Array(WIN);
    for (let t = 0; t < frames; t++) {
        let mean = 0;
        for (let i = 0; i < WIN; i++) {
            // Kaldi works on the 16-bit scale.
            frame[i] = samples[t * HOP + i]! * 32768;
            mean += frame[i]!;
        }
        mean /= WIN;
        for (let i = 0; i < WIN; i++) frame[i] = frame[i]! - mean;
        for (let i = WIN - 1; i > 0; i--) frame[i] = frame[i]! - 0.97 * frame[i - 1]!;
        frame[0] = frame[0]! * (1 - 0.97);
        for (let i = 0; i < WIN; i++) frame[i] = frame[i]! * POVEY[i]!;
        const re = new Float64Array(NFFT);
        const im = new Float64Array(NFFT);
        re.set(frame);
        fft(re, im);
        for (let m = 0; m < NMEL; m++) {
            const bank = BANKS[m]!;
            let energy = 0;
            for (let k = 0; k < bank.length; k++) energy += bank[k]! * (re[k]! * re[k]! + im[k]! * im[k]!);
            data[t * NMEL + m] = Math.log(Math.max(energy, 1.1920929e-7));
        }
    }
    for (let m = 0; m < NMEL; m++) {
        let sum = 0;
        for (let t = 0; t < frames; t++) sum += data[t * NMEL + m]!;
        const mean = sum / Math.max(1, frames);
        for (let t = 0; t < frames; t++) data[t * NMEL + m] = data[t * NMEL + m]! - mean;
    }
    return { data, frames };
}

/** Cosine similarity of two voiceprints (both of length one): about 1 for the same voice, about 0 for unrelated ones. */
export function cosine(a: Float32Array, b: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
    return sum;
}

/** 16-bit PCM at `rate` (mono, or the first of `channels`) as 16 kHz mono, by linear interpolation: enough for a voiceprint. */
export function toVoiceprintRate(pcm: Int16Array, rate: number, channels = 1): Int16Array {
    const mono = channels === 1 ? pcm : Int16Array.from({ length: Math.floor(pcm.length / channels) }, (_, i) => pcm[i * channels]!);
    if (rate === VOICEPRINT_RATE) return mono;
    const length = Math.floor((mono.length * VOICEPRINT_RATE) / rate);
    const out = new Int16Array(length);
    const step = rate / VOICEPRINT_RATE;
    for (let i = 0; i < length; i++) {
        const at = i * step;
        const left = Math.floor(at);
        const right = Math.min(left + 1, mono.length - 1);
        out[i] = Math.round(mono[left]! + (mono[right]! - mono[left]!) * (at - left));
    }
    return out;
}

/** Makes voiceprints. One for the process: the model is loaded once. */
export class Voiceprints {
    private readonly session: ort.InferenceSession;
    private readonly input: string;
    private readonly output: string;

    private constructor(session: ort.InferenceSession) {
        this.session = session;
        this.input = session.inputNames[0]!;
        this.output = session.outputNames.find((name) => name === 'embedding' || name === 'embs') ?? session.outputNames[0]!;
    }

    /** The model, or null when its file isn't there (voices aren't told apart then). */
    static async load(file: string): Promise<Voiceprints | null> {
        if (!fs.existsSync(file)) return null;
        return new Voiceprints(await ort.InferenceSession.create(file, { intraOpNumThreads: 2, interOpNumThreads: 1 }));
    }

    /** The voiceprint (length one) of 16 kHz mono 16-bit audio; null when it is too short. About 130 ms for a phrase. */
    async of(pcm: Int16Array): Promise<Float32Array | null> {
        if (pcm.length < MIN_VOICEPRINT_SECONDS * VOICEPRINT_RATE) return null;
        const features = kaldiFbank(Float32Array.from(pcm, (value) => value / 32768));
        const result = await this.session.run({ [this.input]: new ort.Tensor('float32', features.data, [1, features.frames, NMEL]) }, [this.output]);
        const vector = result[this.output]!.data as Float32Array;
        let norm = 0;
        for (const value of vector) norm += value * value;
        norm = Math.sqrt(norm) || 1;
        return Float32Array.from(vector, (value) => value / norm);
    }
}
