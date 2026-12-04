import z from 'zod';
import { IdSchema, IsoDate } from './common.ts';

// Devices (docs/devices.md): a phone running Jarvis for Android, and later a satellite, paired with a six-digit code and
// signed in with a device token that opens only the listen socket.

/** What a device is: a phone with the Jarvis app; a satellite (docs/hands-free.md, Satellites) later. */
export const DEVICE_KINDS = ['android', 'satellite'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

/** The longest name a device may have ("Pixel 6"). */
export const DEVICE_NAME_MAX = 60;
/** The longest app (or firmware) version a device may report. */
export const DEVICE_APP_MAX = 40;

/** The protocol entry a device signs in with on the listen socket: `device.<token>`, beside `jarvis` (docs/hands-free.md, The socket for devices). */
export const DEVICE_TOKEN_PREFIX = 'device.';

/** A device's name: trimmed, one line. */
const DeviceName = z
    .string()
    .trim()
    .min(1)
    .max(DEVICE_NAME_MAX)
    .refine((value) => !/[\r\n]/.test(value), 'One line');

/** A paired device, as kept in the database. Its token is kept only as its SHA-256, as sessions are (docs/auth.md). */
export const DeviceSchema = z.object({
    _id: IdSchema,
    kind: z.enum(DEVICE_KINDS),
    name: DeviceName,
    /** The SHA-256 (hex) of its device token. The token itself is given to the device once and kept nowhere here. */
    tokenHash: z.string().min(1),
    /** The app's (or firmware's) version it last said it runs; null until it says. */
    app: z.string().max(DEVICE_APP_MAX).nullable(),
    /** Whether the owner's voice has been trained on this device's microphone (part 2: until then a press counts as the owner; docs/android.md, Decided). */
    voiceTrained: z.boolean().default(false),
    createdAt: IsoDate,
    /** When its listen socket last opened; null until it first does. */
    lastSeenAt: IsoDate.nullable()
});
export type Device = z.infer<typeof DeviceSchema>;

/** A device as AI → Devices shows it: never its token's hash; `online` while its listen socket is open. */
export type DeviceView = Omit<Device, 'tokenHash'> & { online: boolean };

/** PUT /ai/device/:id. */
export const DeviceUpdateSchema = z.object({ name: DeviceName }).strict();
export type DeviceUpdate = z.infer<typeof DeviceUpdateSchema>;

/** The six digits of a pairing code. */
export const PAIRING_CODE_LENGTH = 6;

/** POST /ai/device/pair (public): the code shown on AI → Devices, the phone's name, and its app's version. */
export const DevicePairSchema = z
    .object({
        code: z
            .string()
            .trim()
            .regex(/^\d{6}$/),
        name: DeviceName,
        app: z.string().trim().min(1).max(DEVICE_APP_MAX).optional(),
        kind: z.enum(DEVICE_KINDS).default('android')
    })
    .strict();
export type DevicePair = z.infer<typeof DevicePairSchema>;

/** A pairing code as AI → Devices shows it, with the two links its QR codes draw. */
export interface PairingCode {
    code: string;
    expireAt: Date;
    /** `jarvis://pair?host=<host>&code=<code>`: opens the app, which pairs. */
    link: string;
    /** The APK's absolute address on Jarvis's public host. */
    appUrl: string;
}

/** The APK's version, from `jarvis.json` beside it (written by the release; docs/devices.md, The APK). */
export const AndroidAppInfoSchema = z.object({ version: z.string().min(1).max(DEVICE_APP_MAX), versionCode: z.int().positive() });
export type AndroidAppInfo = z.infer<typeof AndroidAppInfoSchema>;
