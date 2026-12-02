import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';

// Voice activity detection (docs/hands-free.md, Finding speech): Silero VAD, run by ONNX Runtime in Jarvis's process. It
// scores each 32 ms of 16 kHz audio (512 samples) from 0 (not speech) to 1 (speech), in well under a millisecond. The model
// carries a state from frame to frame, so each listening session has its own `Vad`; the loaded model is shared.

/** Samples per frame: Silero takes 512 at 16 kHz (32 ms). */
export const VAD_FRAME = 512;

/** The tail of the frame before, given with each frame, so a sound across two frames is seen whole (Silero's own code does it). */
const CONTEXT = 64;

/** The model: Silero VAD v6 (MIT), in the server's `models` folder. */
const MODEL = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../models/silero_vad_v6.onnx');

let loading: Promise<ort.InferenceSession> | null = null;

/** The model, loaded once for the process (one thread: a frame is tiny, and the CPU is shared). */
function session(file = MODEL): Promise<ort.InferenceSession> {
    loading ??= ort.InferenceSession.create(file, { intraOpNumThreads: 1, interOpNumThreads: 1 }).catch((error: unknown) => {
        loading = null;
        throw error;
    });
    return loading;
}

/** One stream's voice detection: `score` each 512-sample frame, in order. */
export class Vad {
    private readonly model: ort.InferenceSession;
    private state: ort.Tensor = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    private context = new Float32Array(CONTEXT);
    private readonly rate = new ort.Tensor('int64', BigInt64Array.from([16_000n]), [1]);

    private constructor(model: ort.InferenceSession) {
        this.model = model;
    }

    /** A detector for one stream (the model is loaded the first time). */
    static async create(file?: string): Promise<Vad> {
        return new Vad(await session(file));
    }

    /** How likely `frame` (512 samples of 16-bit PCM) is speech, 0 to 1. */
    async score(frame: Int16Array): Promise<number> {
        const input = new Float32Array(CONTEXT + VAD_FRAME);
        input.set(this.context, 0);
        for (let i = 0; i < VAD_FRAME; i++) input[CONTEXT + i] = (frame[i] ?? 0) / 32768;
        this.context = input.slice(-CONTEXT);
        const out = await this.model.run({ input: new ort.Tensor('float32', input, [1, input.length]), state: this.state, sr: this.rate });
        this.state = out.stateN as ort.Tensor;
        return (out.output as ort.Tensor).data[0] as number;
    }

    /** Starts afresh (a new stream on the same detector). */
    reset(): void {
        this.state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
        this.context = new Float32Array(CONTEXT);
    }
}
