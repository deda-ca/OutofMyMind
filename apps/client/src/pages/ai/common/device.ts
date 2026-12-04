import QRCode from 'qrcode';

// AI → Devices (docs/devices.md): what the page shows, kept out of the .vue file to be tested.

/** The time left on a pairing code, as `m:ss` (`9:05`); `0:00` once it has expired. */
export function timeLeft(expireAt: string, now: number = Date.now()): string {
    const seconds = Math.max(0, Math.ceil((new Date(expireAt).getTime() - now) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Whether a pairing code has expired. */
export function expired(expireAt: string, now: number = Date.now()): boolean {
    return new Date(expireAt).getTime() <= now;
}

/**
 * A QR code of `text` as an SVG image (a `data:` URL for an `<img>`), drawn here by the `qrcode` package bundled with the
 * app: never by a service elsewhere, as nothing on this private assistant is loaded from another site.
 */
export async function qrImage(text: string): Promise<string> {
    const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
