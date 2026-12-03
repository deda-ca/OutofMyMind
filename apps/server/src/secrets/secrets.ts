import crypto from 'node:crypto';

// Secrets kept in db.json, encrypted (docs/accounts.md): AES-256-GCM, with a key derived from the key encryption secret
// (docs/auth.md) for one purpose, so each use has its own key and the secret itself is never used as one. The connected
// accounts' refresh tokens are the first; the Vault (docs/vault.md) is next.

/** Encrypts and decrypts for one purpose (`accounts`). */
export class SecretBox {
    private readonly key: Buffer;

    /** `secret`: the key encryption secret; `purpose`: the HKDF info, which keeps this key apart from the others. */
    constructor(secret: string, purpose: string) {
        this.key = Buffer.from(crypto.hkdfSync('sha256', secret, '', `jarvis-secrets:${purpose}`, 32));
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
