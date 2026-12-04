import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { AppError, StatusCode, generateId, type Logger } from '../utility/index.ts';
import { AndroidAppInfoSchema, PAIRING_CODE_LENGTH, type Device, type DevicePair, type DeviceUpdate, type DeviceView, type Id, type PairingCode } from '../types/index.ts';
import type { Database } from '../db/index.ts';

/** How long a pairing code is good for. */
export const PAIRING_CODE_TTL_MS = 10 * 60_000;
/** Wrong codes a pairing code takes before it is ended: a guess has 1 in a million each, so a few tries are safe. */
export const PAIRING_CODE_TRIES = 5;
/** The most devices paired at once, so the database stays small. */
export const MAX_DEVICES = 20;
/** A device token's random bytes: 256 bits, base64url (43 characters, all valid in a WebSocket protocol entry). */
const TOKEN_BYTES = 32;
/** The longest token looked at: anything longer isn't one. */
const TOKEN_MAX = 200;

/** The APK and its version, in `androidDir` (docs/devices.md, The APK). */
export const ANDROID_APP_FILE = 'jarvis.apk';
export const ANDROID_APP_INFO_FILE = 'jarvis.json';

/** What the device model receives. */
export interface DeviceContext {
    logger: Logger;
    db: Database;
    /** Where the release puts the APK and its version: `<dataDir>/system/android`. */
    androidDir: string;
    /** Jarvis's public address (`publicAddress`, config.ts): the pairing link's host, and the APK's origin. */
    address: { host: string; origin: string };
    /** A device was paired, renamed or removed, or went online or offline: AI → Devices reloads. */
    onChange?: () => void;
    /** The clock; tests move it. */
    now?: () => Date;
}

/** The live pairing code: one at a time. */
interface Pairing {
    code: string;
    expireAt: Date;
    /** Wrong codes tried against it. */
    tries: number;
}

/**
 * Devices (domain `device`, area `ai`; docs/devices.md): phones running Jarvis for Android, and later satellites. Paired
 * with a six-digit code (one live at a time, ten minutes, good once, a few tries), exchanged on a public route for a
 * **device token**: long and random, given to the device once and kept only as its SHA-256, as sessions are. The token
 * opens only the listen socket (`authenticate`, called from the router's `upgrade`); every other route refuses it, as it
 * is no access token. A device is online while a listen socket of its own is open (`connect`); removing it ends its token
 * at once and closes its sockets.
 */
export class DeviceModel {
    private readonly logger: Logger;
    private readonly db: Database;
    private readonly androidDir: string;
    private readonly address: { host: string; origin: string };
    private readonly onChange: () => void;
    private readonly now: () => Date;
    private pairing: Pairing | null = null;
    /** The open listen sockets by device: how to close each. */
    private readonly sockets = new Map<Id, Set<() => void>>();

    constructor(ctx: DeviceContext) {
        this.logger = ctx.logger;
        this.db = ctx.db;
        this.androidDir = ctx.androidDir;
        this.address = ctx.address;
        this.onChange = ctx.onChange ?? (() => undefined);
        this.now = ctx.now ?? (() => new Date());
    }

    public start(): void {
        this.logger.debug('Device model started.');
    }

    /** Closes the devices' sockets (the listen model ends their sessions too). */
    public stop(): void {
        for (const closes of this.sockets.values()) for (const close of closes) close();
        this.sockets.clear();
        this.pairing = null;
    }

    /** Every device, oldest first, with whether it is online. Never a token or its hash. */
    public async list(): Promise<DeviceView[]> {
        return (await this.db.ai.device.findAll()).map((device) => this.view(device));
    }

    /** Renames a device. `404 api.device.notFound`. */
    public async rename(id: Id, input: DeviceUpdate): Promise<void> {
        if (!(await this.db.ai.device.updateName(id, input.name))) throw new AppError(StatusCode.NotFound, 'api.device.notFound');
        this.logger.info({ deviceId: id }, 'Device renamed.');
        this.onChange();
    }

    /** Removes a device: its token is refused from now on, and its open sockets close. `404 api.device.notFound`. */
    public async remove(id: Id): Promise<void> {
        if (!(await this.db.ai.device.deleteOne(id))) throw new AppError(StatusCode.NotFound, 'api.device.notFound');
        const closes = this.sockets.get(id);
        this.sockets.delete(id);
        for (const close of closes ?? []) close();
        this.logger.info({ deviceId: id, closed: closes?.size ?? 0 }, 'Device removed.');
        this.onChange();
    }

    /**
     * A new pairing code, in place of any live one: six digits, good for ten minutes, once, with a few tries. With the two
     * links AI → Devices draws as QR codes. `409 api.device.tooMany` with MAX_DEVICES paired.
     */
    public async pairingCode(): Promise<PairingCode> {
        if ((await this.db.ai.device.findAll()).length >= MAX_DEVICES) throw new AppError(StatusCode.Conflict, 'api.device.tooMany', { params: { max: MAX_DEVICES } });
        const code = String(crypto.randomInt(0, 10 ** PAIRING_CODE_LENGTH)).padStart(PAIRING_CODE_LENGTH, '0');
        this.pairing = { code, expireAt: new Date(this.now().getTime() + PAIRING_CODE_TTL_MS), tries: 0 };
        this.logger.info({ expireAt: this.pairing.expireAt }, 'A pairing code was made.');
        return { code, expireAt: this.pairing.expireAt, link: this.pairingLink(code), appUrl: this.appUrl() };
    }

    /** `jarvis://pair?host=<host>&code=<code>`: what the pairing QR code holds; the phone's camera opens the app with it. */
    public pairingLink(code: string): string {
        return `jarvis://pair?host=${encodeURIComponent(this.address.host)}&code=${code}`;
    }

    /** The APK's absolute address on the public host: the download QR code. */
    public appUrl(): string {
        return `${this.address.origin}/api/v1/android/app.apk`;
    }

    /**
     * The public exchange (POST /ai/device/pair): the live code, while it is good, for a new device and its token, given
     * here once. A wrong code counts against the live one, which ends after PAIRING_CODE_TRIES; a used or expired code is
     * refused. Every refusal is `401 api.device.invalidCode`, so it says nothing about which. `409 api.device.tooMany`.
     */
    public async pair(input: DevicePair): Promise<{ token: string; device: DeviceView }> {
        const pairing = this.pairing;
        const now = this.now();
        if (!pairing) throw this.refused('no live code');
        if (pairing.expireAt <= now) {
            this.pairing = null;
            throw this.refused('the code expired');
        }
        if (!crypto.timingSafeEqual(Buffer.from(pairing.code), Buffer.from(input.code.padEnd(PAIRING_CODE_LENGTH).slice(0, PAIRING_CODE_LENGTH)))) {
            pairing.tries++;
            if (pairing.tries >= PAIRING_CODE_TRIES) this.pairing = null;
            throw this.refused(pairing.tries >= PAIRING_CODE_TRIES ? 'a wrong code, the last try' : 'a wrong code');
        }
        // Good once, whatever happens next.
        this.pairing = null;
        if ((await this.db.ai.device.findAll()).length >= MAX_DEVICES) throw new AppError(StatusCode.Conflict, 'api.device.tooMany', { params: { max: MAX_DEVICES } });
        const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
        const device: Device = {
            _id: generateId(),
            kind: input.kind,
            name: input.name,
            tokenHash: hashToken(token),
            app: input.app ?? null,
            voiceTrained: false,
            createdAt: now,
            lastSeenAt: null
        };
        await this.db.ai.device.insertOne(device);
        this.logger.info({ deviceId: device._id, kind: device.kind, name: device.name }, 'A device was paired.');
        this.onChange();
        return { token, device: this.view(device) };
    }

    /**
     * The device a token belongs to: its SHA-256 compared with every device's in constant time, so neither the time nor
     * the order says how close a guess was. `401 api.device.invalidToken` when none has it (removed, or never paired).
     */
    public async authenticate(token: string | undefined): Promise<Device> {
        if (typeof token !== 'string' || token === '' || token.length > TOKEN_MAX) throw new AppError(StatusCode.Unauthorized, 'api.device.invalidToken');
        const hash = Buffer.from(hashToken(token), 'hex');
        let found: Device | null = null;
        for (const device of await this.db.ai.device.findAll()) {
            const stored = Buffer.from(device.tokenHash, 'hex');
            if (stored.length === hash.length && crypto.timingSafeEqual(stored, hash)) found = device;
        }
        if (!found) throw new AppError(StatusCode.Unauthorized, 'api.device.invalidToken');
        return found;
    }

    /**
     * A device's listen socket opened: it is online, and seen now. `close` closes the socket (Remove calls it). Returns
     * what to call when the socket closes.
     */
    public connect(device: Device, close: () => void): () => void {
        let closes = this.sockets.get(device._id);
        if (!closes) this.sockets.set(device._id, (closes = new Set()));
        closes.add(close);
        // AI → Devices is told once the time is written, so it reloads with it.
        void this.seen(device._id)
            .catch((error: unknown) => this.logger.warn({ err: error, deviceId: device._id }, 'Could not note when the device was seen.'))
            .finally(() => this.onChange());
        this.logger.info({ deviceId: device._id, name: device.name }, 'A device connected.');
        return () => {
            const open = this.sockets.get(device._id);
            if (!open?.delete(close)) return;
            if (open.size === 0) this.sockets.delete(device._id);
            this.logger.info({ deviceId: device._id }, 'A device disconnected.');
            this.onChange();
        };
    }

    /** Notes that a device was seen now, and the app version it runs when it says (part 2: its `hello`). A removed one is skipped. */
    public async seen(id: Id, app?: string): Promise<void> {
        await this.db.ai.device.updateSeen(id, this.now(), app);
    }

    /** Whether the device has a listen socket open. */
    public isOnline(id: Id): boolean {
        return (this.sockets.get(id)?.size ?? 0) > 0;
    }

    /** The APK's file, to send. `404 api.device.noApp` until the release puts it there. */
    public async appFile(): Promise<string> {
        const file = path.join(this.androidDir, ANDROID_APP_FILE);
        const found = await fs.stat(file).catch(() => null);
        if (!found?.isFile()) throw new AppError(StatusCode.NotFound, 'api.device.noApp');
        return file;
    }

    /**
     * The APK's version, for the app's Update: `available` when the APK is there, and its `version` and `versionCode`
     * from `jarvis.json` beside it (null when that is missing or not valid).
     */
    public async appInfo(): Promise<{ available: boolean; version: string | null; versionCode: number | null }> {
        const available = await this.appFile().then(
            () => true,
            () => false
        );
        let info = null;
        try {
            const parsed = AndroidAppInfoSchema.safeParse(JSON.parse(await fs.readFile(path.join(this.androidDir, ANDROID_APP_INFO_FILE), 'utf8')));
            if (parsed.success) info = parsed.data;
            else this.logger.warn({ file: ANDROID_APP_INFO_FILE }, 'The APK’s version file is not valid.');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.logger.warn({ err: error }, 'The APK’s version file could not be read.');
        }
        return { available, version: info?.version ?? null, versionCode: info?.versionCode ?? null };
    }

    private view(device: Device): DeviceView {
        const { tokenHash: _hash, ...rest } = device;
        return { ...rest, online: this.isOnline(device._id) };
    }

    private refused(why: string): AppError {
        this.logger.warn({ why }, 'A pairing was refused.');
        return new AppError(StatusCode.Unauthorized, 'api.device.invalidCode');
    }
}

/** The SHA-256 (hex) of a device token: all that is kept of it. */
export function hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
}
