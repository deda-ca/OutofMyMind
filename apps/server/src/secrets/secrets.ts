import crypto from 'node:crypto';

// Secrets kept in the database, encrypted: AES-256-GCM, with a key derived from the key encryption secret (docs/auth.md) for
// one purpose, so each use has its own key and the secret itself is never used as one. The Vault (docs/vault.md) wraps
// its vault key with the one for `vault`, and encrypts its entries' secrets with the vault key itself.

/** Encrypts and decrypts for one purpose (`vault`), or with a key of its own (the vault key). */
export class SecretBox {
    private readonly key: Buffer;

    /**
     * `secret`: the key encryption secret, and `purpose`, the HKDF info, which keeps this key apart from the others. Or
     * `secret` a 32-byte key, used as it is (the vault key).
     */
    constructor(secret: string | Buffer, purpose = '') {
        if (Buffer.isBuffer(secret)) {
            if (secret.length !== 32) throw new Error('A key is 32 bytes.');
            this.key = Buffer.from(secret);
        } else this.key = Buffer.from(crypto.hkdfSync('sha256', secret, '', `jarvis-secrets:${purpose}`, 32));
    }

    /** Forgets the key (the Vault locked): zeroed, so a copy of the memory has it no longer. */
    public wipe(): void {
        this.key.fill(0);
    }

    /** `v1.<iv>.<tag>.<data>`, base64url. `context` (an id) is bound to it: decrypting needs the same one. */
    public encrypt(text: string, context = ''): string {
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
        cipher.setAAD(Buffer.from(context));
        const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
        return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
    }

    /** Throws when it isn't one this wrote with this key and context (the wrong secret, or a damaged value). */
    public decrypt(sealed: string, context = ''): string {
        const [version, iv, tag, data] = sealed.split('.');
        if (version !== 'v1' || !iv || !tag || data === undefined) throw new Error('Not a value this version encrypted.');
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
        decipher.setAAD(Buffer.from(context));
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    }
}
