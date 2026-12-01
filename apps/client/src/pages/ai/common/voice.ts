// AI → Voices (docs/voices.md): the rules the add form checks before sending, and reading a file as base64.

/** A voice's name, as the server takes it: its folder. */
export const VOICE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;

/** The largest recording: audio.cpp takes an inline voice of up to 5 MiB. */
export const VOICE_AUDIO_MAX = 5 * 1024 * 1024;

/** Bytes as base64, in slices, so a large file doesn't overflow the call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    return btoa(binary);
}

/** A file's contents as base64. */
export async function fileToBase64(file: Blob): Promise<string> {
    return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
}

/** Megabytes, to one decimal. */
export function megabytes(bytes: number): string {
    return (bytes / 1024 / 1024).toFixed(1);
}
