import crypto from 'node:crypto';
import { promisify } from 'node:util';

import { type Logger, generateId, AppError, StatusCode } from '../utility/index.ts';
import type { CryptoKey } from '../types/index.ts';
import type { Database } from '../db/index.ts';
import type { AuthContext } from './auth.ts';

const generateKeyPair = promisify(crypto.generateKeyPair);

/** A key with its public and (decrypted) private key objects, ready to sign and verify. */
export type CryptoKeyObject = CryptoKey & {
    publicKeyObject: crypto.KeyObject;
    privateKeyObject: crypto.KeyObject;
};

/**
 * The signing keys. Kept in the database, with its private key encrypted by the key encryption secret (a separate file),
 * and loaded into memory on start: signing and verifying never read the database. The newest key signs; every key verifies.
 *
 * Not done yet: rotation. When it is, the older keys keep verifying until the tokens they signed have expired.
 */
export class AuthKeys {
    private readonly db: Database;
    private readonly secret: string;
    private readonly logger: Logger;

    /** The key that signs new tokens; `null` until `start()`. */
    private activeKey: CryptoKeyObject | null = null;
    /** Every key by ID. */
    private readonly cache = new Map<number, CryptoKeyObject>();

    constructor(ctx: AuthContext) {
        this.db = ctx.db;
        this.secret = ctx.config.keyEncryptionSecret;
        this.logger = ctx.logger;
    }

    /** Loads the keys, and creates the first one when there is none. */
    public async start(): Promise<void> {
        for (const key of await this.db.auth.key.findAll()) this.load(key);
        if (this.cache.size === 0) await this.create();
        // The newest signs (IDs grow with time).
        this.activeKey = [...this.cache.values()].reduce((newest, key) => (key._id > newest._id ? key : newest));
    }

    /** The key that signs new tokens. */
    public getActive(): CryptoKeyObject {
        if (this.activeKey == null) throw new Error('AuthKeys not started: call start() first');
        return this.activeKey;
    }

    /** A key by ID, to verify a token; `null` if there is none. */
    public get(id: number): CryptoKeyObject | null {
        return this.cache.get(id) ?? null;
    }

    /** Makes a key, stores it, and caches it. */
    private async create(): Promise<CryptoKeyObject> {
        const { publicKey, privateKey } = await generateKeyPair('rsa', {
            modulusLength: 2048,
            publicKeyEncoding: { type: 'spki', format: 'pem' },
            privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: this.secret }
        });
        const key: CryptoKey = { _id: generateId(), algorithm: 'RS256', publicKey, privateKey, createdAt: new Date() };
        await this.db.auth.key.insertOne(key);
        this.logger.info(`Created the signing key ${key._id}`);
        return this.load(key);
    }

    /** Decrypts the key's private key and caches the key. */
    private load(key: CryptoKey): CryptoKeyObject {
        let privateKeyObject: crypto.KeyObject;
        try {
            privateKeyObject = crypto.createPrivateKey({ key: key.privateKey, passphrase: this.secret });
        } catch (error: unknown) {
            // The wrong secret, or a damaged key. Not a request's fault, and nothing to do but stop.
            throw new AppError(StatusCode.ServerError, 'api.auth.signingKeyInvalid', { cause: error });
        }
        const keyObject = { ...key, publicKeyObject: crypto.createPublicKey(key.publicKey), privateKeyObject };
        this.cache.set(key._id, keyObject);
        return keyObject;
    }
}
