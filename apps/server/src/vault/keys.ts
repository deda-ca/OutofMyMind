import crypto from 'node:crypto';

import { SecretBox } from '../secrets/secrets.ts';
import type { VaultKeyRecord } from '../types/index.ts';

// The vault key (docs/vault.md, Keys): 32 random bytes, made once. Every secret of the Vault is encrypted with it, bound to
// its entry's id and its field's name. It is kept wrapped by `SecretBox` for `vault` (a key derived from the key
// encryption secret); with a passphrase, wrapped first by a key made from the passphrase (scrypt), so the data folder
// alone can't open it. Changing or removing the passphrase wraps the same key again: no entry is encrypted again.

/** scrypt's cost: N 2¹⁷, r 8, p 1 (about half a second). Tests use less. */
export interface ScryptParams {
    n: number;
    r: number;
    p: number;
}

export const SCRYPT_PARAMS: ScryptParams = { n: 2 ** 17, r: 8, p: 1 };

/** What the vault key is bound to when it is wrapped. */
const KEY_CONTEXT = 'vault-key';

/** The passphrase didn't open the vault key. */
export class WrongPassphrase extends Error {
    constructor() {
        super('The passphrase didn’t open the vault key.');
        this.name = 'WrongPassphrase';
    }
}

/** A key from the passphrase: scrypt, with the salt and cost kept beside the wrapped key. */
async function passphraseKey(passphrase: string, salt: string, params: ScryptParams): Promise<Buffer> {
    return new Promise((resolve, reject) =>
        crypto.scrypt(passphrase.normalize('NFC'), Buffer.from(salt, 'base64url'), 32, { N: params.n, r: params.r, p: params.p, maxmem: 256 * params.n * params.r + 1024 * 1024 }, (error, key) =>
            error ? reject(error) : resolve(key)
        )
    );
}

/** A new vault key. */
export function newVaultKey(): Buffer {
    return crypto.randomBytes(32);
}

/** The vault key wrapped: by `outer` (SecretBox for `vault`), and first by the passphrase when there is one. */
export async function wrapVaultKey(key: Buffer, outer: SecretBox, passphrase: string | null, params: ScryptParams = SCRYPT_PARAMS, createdAt = new Date()): Promise<VaultKeyRecord> {
    const plain = key.toString('base64');
    if (passphrase === null) return { wrapped: outer.encrypt(plain, KEY_CONTEXT), passphrase: null, createdAt };
    const salt = crypto.randomBytes(16).toString('base64url');
    const inner = new SecretBox(await passphraseKey(passphrase, salt, params));
    const wrapped = outer.encrypt(inner.encrypt(plain, KEY_CONTEXT), KEY_CONTEXT);
    inner.wipe();
    return { wrapped, passphrase: { salt, n: params.n, r: params.r, p: params.p }, createdAt };
}

/**
 * The vault key, unwrapped. Throws `WrongPassphrase` when the passphrase doesn't open it, and an `Error` when the key
 * encryption secret doesn't (another install's data folder, or a damaged file).
 */
export async function unwrapVaultKey(record: VaultKeyRecord, outer: SecretBox, passphrase: string | null): Promise<Buffer> {
    let middle: string;
    try {
        middle = outer.decrypt(record.wrapped, KEY_CONTEXT);
    } catch {
        throw new Error('The vault key couldn’t be unwrapped with the key encryption secret.');
    }
    if (!record.passphrase) return Buffer.from(middle, 'base64');
    if (passphrase === null) throw new WrongPassphrase();
    const inner = new SecretBox(await passphraseKey(passphrase, record.passphrase.salt, record.passphrase));
    try {
        return Buffer.from(inner.decrypt(middle, KEY_CONTEXT), 'base64');
    } catch {
        throw new WrongPassphrase();
    } finally {
        inner.wipe();
    }
}

/** Encrypts and decrypts the Vault's secrets with the vault key, each bound to its entry's id and its field's name. */
export class FieldBox {
    private readonly box: SecretBox;

    constructor(key: Buffer) {
        this.box = new SecretBox(key);
    }

    public seal(id: string, field: string, value: string): string {
        return this.box.encrypt(value, `${id}\n${field}`);
    }

    /** Throws when it isn't this entry's, or this field's. */
    public open(id: string, field: string, sealed: string): string {
        return this.box.decrypt(sealed, `${id}\n${field}`);
    }

    public wipe(): void {
        this.box.wipe();
    }
}
