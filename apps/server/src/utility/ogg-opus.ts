import { randomInt } from 'node:crypto';

import { toMono, type PcmAudio } from './speech.ts';

// Voice notes (docs/messengers.md, Voice notes): Telegram's and WhatsApp's are Ogg Opus. Decoded with ogg-opus-decoder
// (WebAssembly) to the 16 kHz the dictation model hears; a spoken reply encoded with libopus-wasm (WebAssembly), the Ogg
// pages around its packets written here, after RFC 7845 (Opus in Ogg) and RFC 3533 (Ogg): small and fully specified. No
// program to install; the libraries are loaded the first time a voice note comes or goes.

/** The rate voice notes are decoded to and encoded from: the dictation model's. */
export const VOICE_NOTE_RATE = 16_000;
/** The bitrate of a voice note sent: plenty for speech. */
const BITRATE = 32_000;
/** 20 ms frames, at 16 kHz. */
const FRAME_SAMPLES = 320;
/** An Ogg Opus stream's positions are counted at 48 kHz, whatever its rate. */
const GRANULE_PER_SAMPLE = 48_000 / VOICE_NOTE_RATE;
/** About a second of packets per Ogg page. */
const PACKETS_PER_PAGE = 50;
const VENDOR = 'Jarvis (libopus-wasm)';

/** A voice note decoded: 16 kHz mono PCM, and its length in seconds. */
export interface DecodedVoice {
    audio: PcmAudio;
    seconds: number;
}

/** Decodes an Ogg Opus file (a voice note) to 16 kHz mono. Throws an `Error` when it isn't one, or holds no audio. */
export async function decodeOggOpus(data: Uint8Array): Promise<DecodedVoice> {
    const { OggOpusDecoder } = await import('ogg-opus-decoder');
    const decoder = new OggOpusDecoder();
    await decoder.ready;
    try {
        const decoded = await decoder.decodeFile(data);
        const channels = decoded.channelData.length;
        const frames = decoded.samplesDecoded;
        if (!channels || !frames) throw new Error('The voice note holds no audio.');
        const pcm = Buffer.alloc(frames * channels * 2);
        for (let frame = 0; frame < frames; frame++)
            for (let channel = 0; channel < channels; channel++) {
                const value = decoded.channelData[channel]![frame]!;
                pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value * 32767))), (frame * channels + channel) * 2);
            }
        const audio = toMono({ rate: decoded.sampleRate, channels, pcm }, VOICE_NOTE_RATE);
        return { audio, seconds: audio.pcm.length / 2 / VOICE_NOTE_RATE };
    } finally {
        decoder.free();
    }
}

/** Encodes speech (any rate, mixed to mono at 16 kHz) as an Ogg Opus voice note. */
export async function encodeOggOpus(speech: PcmAudio): Promise<{ data: Uint8Array; seconds: number }> {
    const audio = toMono(speech, VOICE_NOTE_RATE);
    const samples = new Int16Array(audio.pcm.length / 2);
    for (let at = 0; at < samples.length; at++) samples[at] = audio.pcm.readInt16LE(at * 2);
    const { Application, Signal, createEncoder } = await import('libopus-wasm');
    const encoder = await createEncoder({
        sampleRate: VOICE_NOTE_RATE,
        channels: 1,
        application: Application.Audio,
        signal: Signal.Voice,
        bitrate: BITRATE,
        complexity: 10,
        frameSize: FRAME_SAMPLES
    });
    try {
        // The encoder's output lags by `lookahead` samples: as many zeros more, so the end is encoded too. The decoder
        // skips the first `lookahead` (pre-skip), and the last page's position cuts the padding off the end.
        const lookahead = encoder.getLookahead();
        const padded = new Int16Array(Math.max(1, Math.ceil((samples.length + lookahead) / FRAME_SAMPLES)) * FRAME_SAMPLES);
        padded.set(samples);
        const packets: Uint8Array[] = [];
        for (let at = 0; at < padded.length; at += FRAME_SAMPLES) packets.push(encoder.encode(padded.subarray(at, at + FRAME_SAMPLES)));
        const preSkip = lookahead * GRANULE_PER_SAMPLE;
        const ogg = new OggWriter(randomInt(0, 2 ** 32 - 1));
        ogg.page([opusHead(preSkip)], 0, { first: true });
        ogg.page([opusTags()], 0);
        // The last packet on a page of its own: decoders disagree on a first audio page that is also the last.
        const body = packets.slice(0, -1);
        for (let at = 0; at < body.length; at += PACKETS_PER_PAGE) {
            const page = body.slice(at, at + PACKETS_PER_PAGE);
            ogg.page(page, (at + page.length) * FRAME_SAMPLES * GRANULE_PER_SAMPLE);
        }
        ogg.page(packets.slice(-1), preSkip + samples.length * GRANULE_PER_SAMPLE, { last: true });
        return { data: ogg.bytes(), seconds: samples.length / VOICE_NOTE_RATE };
    } finally {
        encoder.free();
    }
}

/** RFC 7845 §5.1: the identification header. */
function opusHead(preSkip: number): Uint8Array {
    const head = new Uint8Array(19);
    const view = new DataView(head.buffer);
    head.set(ascii('OpusHead'), 0);
    head[8] = 1; // version
    head[9] = 1; // channels
    view.setUint16(10, preSkip, true);
    view.setUint32(12, VOICE_NOTE_RATE, true); // the input's rate, for information
    view.setInt16(16, 0, true); // output gain
    head[18] = 0; // channel mapping family 0: mono or stereo
    return head;
}

/** RFC 7845 §5.2: the comment header (Vorbis comments), with only the vendor. */
function opusTags(): Uint8Array {
    const vendor = new TextEncoder().encode(VENDOR);
    const tags = new Uint8Array(8 + 4 + vendor.length + 4);
    const view = new DataView(tags.buffer);
    tags.set(ascii('OpusTags'), 0);
    view.setUint32(8, vendor.length, true);
    tags.set(vendor, 12);
    view.setUint32(12 + vendor.length, 0, true);
    return tags;
}

/** Ogg pages, each holding whole packets. */
class OggWriter {
    private readonly pages: Uint8Array[] = [];
    private sequence = 0;
    private readonly serial: number;

    constructor(serial: number) {
        this.serial = serial;
    }

    /** One page of packets that start and end on it; `granule` is the position at its end, at 48 kHz. */
    page(packets: Uint8Array[], granule: number, flags: { first?: boolean; last?: boolean } = {}): void {
        const lacing: number[] = [];
        for (const packet of packets) {
            let left = packet.length;
            for (; left >= 255; left -= 255) lacing.push(255);
            // A value under 255 ends the packet (0 when it is a multiple of 255).
            lacing.push(left);
        }
        if (lacing.length > 255) throw new Error('Too many segments for one Ogg page.');
        const size = packets.reduce((sum, packet) => sum + packet.length, 0);
        const page = new Uint8Array(27 + lacing.length + size);
        const view = new DataView(page.buffer);
        page.set(ascii('OggS'), 0);
        page[4] = 0; // version
        page[5] = (flags.first ? 0x02 : 0) | (flags.last ? 0x04 : 0);
        view.setBigUint64(6, BigInt(granule), true);
        view.setUint32(14, this.serial, true);
        view.setUint32(18, this.sequence++, true);
        page[26] = lacing.length;
        page.set(lacing, 27);
        let at = 27 + lacing.length;
        for (const packet of packets) {
            page.set(packet, at);
            at += packet.length;
        }
        // The checksum is over the page with its own field as zero.
        view.setUint32(22, oggCrc(page), true);
        this.pages.push(page);
    }

    bytes(): Uint8Array {
        const out = new Uint8Array(this.pages.reduce((sum, page) => sum + page.length, 0));
        let at = 0;
        for (const page of this.pages) {
            out.set(page, at);
            at += page.length;
        }
        return out;
    }
}

/** Ogg's CRC-32: polynomial 0x04c11db7, not reflected, starting from 0. */
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let index = 0; index < 256; index++) {
        let value = index << 24;
        for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
        table[index] = value >>> 0;
    }
    return table;
})();

function oggCrc(data: Uint8Array): number {
    let crc = 0;
    for (const byte of data) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]!) >>> 0;
    return crc;
}

function ascii(text: string): Uint8Array {
    return Uint8Array.from(text, (char) => char.charCodeAt(0));
}
