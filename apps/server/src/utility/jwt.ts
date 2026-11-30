import { z } from 'zod';
import crypto from 'node:crypto';
import { IdSchema } from '../types/common.ts';

/** Used internally to map the JWT `alg` to the node:crypto algorithm. */
export interface JwtDigest {
    alg: string;
    options: { padding?: number; saltLength?: number };
    isHmac?: boolean;
}

// A map of the algorithms that converts a JWT `alg` to node: crypt algorithm.
const Hashes: Record<string, JwtDigest> = Object.freeze({
    RS256: { alg: 'RSA-SHA256', options: {} },
    RS384: { alg: 'RSA-SHA384', options: {} },
    RS512: { alg: 'RSA-SHA512', options: {} },
    PS256: { alg: 'RSA-SHA256', options: { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST } },
    PS384: { alg: 'RSA-SHA384', options: { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST } },
    PS512: { alg: 'RSA-SHA512', options: { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST } }
});

export const JwtHeaderSchema = z.object({
    typ: z.string().trim().min(1),
    kid: IdSchema,
    alg: z.enum(Object.keys(Hashes) as [keyof typeof Hashes, ...string[]])
});

const JwtTimeClaim = z
    .number()
    .int()
    .nonnegative()
    .transform((v) => new Date(v * 1000));

export const JwtPayloadSchema = z
    .object({
        /** The issuer. */
        iss: z.string().optional(),
        /** The user. */
        sub: IdSchema.optional(),
        /** The session the token was issued for. */
        sid: IdSchema.optional(),
        /** The token's own id. */
        jti: IdSchema.optional(),

        exp: JwtTimeClaim,
        iat: JwtTimeClaim.optional(),
        nbf: JwtTimeClaim.optional()
    })
    .loose();

export type JwtHeader = z.infer<typeof JwtHeaderSchema>;
export type JwtPayload = z.infer<typeof JwtPayloadSchema>;

/** JWT token. Contains all the parts of the JWT for further validation and manipulation. */
export interface JwtToken {
    header: JwtHeader;
    payload: JwtPayload;
    signature: string;
    secured: string;
    jwt: string;
}

/** JWT error. */
export class JwtError extends Error {}

/**
 * A very clean implementation of a JWT (JSON Web Token). No dependencies except for the built-in nodejs crypto library.
 */
export class JWT {
    /** Decodes/parses the given JWT string and returns a token object. Returns null if the token is invalid. */
    static decode(jwt: string): JwtToken | JwtError {
        // Insure the given to token is a string.
        if (!jwt || typeof jwt !== 'string') return new JwtError('JWT must be a valid string');
        // Split the JWT into it's different parts and make sure they are all there.
        const parts = jwt.trim().split('.');
        if (parts.length < 3) return new JwtError('JWT must have at least 3 parts');

        // Parse the header and payload.
        let jsonHeader: JwtHeader;
        let jsonPayload: JwtPayload;
        try {
            jsonHeader = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as JwtHeader;
            jsonPayload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as JwtPayload;
        } catch (error) {
            return new JwtError('Invalid JWT header or payload', error as Error);
        }

        // Parse and validate the header.
        const header = JwtHeaderSchema.safeParse(jsonHeader);
        if (!header.success) return new JwtError('Invalid JWT header claims', header.error);
        // Parse and validate the payload.
        const payload = JwtPayloadSchema.safeParse(jsonPayload);
        if (!payload.success) return new JwtError('Invalid JWT payload claims', payload.error);

        // Extract the signature and secured part.
        const signature = parts[2];
        const secured = parts[0] + '.' + parts[1];
        return { header: header.data, payload: payload.data, signature, secured, jwt };
    }

    /**
     * Encodes/serializes a given token header and payload to a signed JWT using the private key and it's passphrase.
     * if `alg` is not set in the header then it will default to `RS256`.
     * if `iat` is not set in the payload then it will default to the current date.
     */
    static encode(header: JwtHeader, payload: JwtPayload, privateKey: crypto.KeyObject): JwtToken | JwtError {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (privateKey == null) return new JwtError('Missing private key');

        // Make a copy of the header and payload.
        header = { ...header };
        payload = { ...payload };
        if (!Object.hasOwn(header, 'alg')) header.alg = 'RS256';
        if (!Object.hasOwn(payload, 'iat')) payload.iat = new Date();

        const digest = Hashes[header.alg];
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (digest == null) return new JwtError('Invalid algorithm');

        // Encode the dates as Unix timestamps on the wire only; the returned payload keeps them as Dates, like decode().
        const wirePayload: Record<string, unknown> = { ...payload };
        for (const key of Object.keys(wirePayload)) {
            const value = wirePayload[key];
            if (value instanceof Date) wirePayload[key] = Math.floor(value.getTime() / 1000);
        }

        // Serialize the header and payload.
        const headerPart = Buffer.from(JSON.stringify(header)).toString('base64url');
        const payloadPart = Buffer.from(JSON.stringify(wirePayload)).toString('base64url');
        const securedPart = headerPart + '.' + payloadPart;
        // Sign it then build the final JWT.
        const signature = crypto.sign(digest.alg, Buffer.from(securedPart, 'utf-8'), { ...digest.options, key: privateKey }).toString('base64url');
        // Return the token back.
        const jwt = securedPart + '.' + signature;
        return { header, payload, signature, secured: securedPart, jwt };
    }

    /** Checks if the given token is valid. */
    static isValid(jwt: JwtToken | string, expectedHeader: JwtHeader, expectedPayload: Omit<JwtPayload, 'exp'>, publicKey: crypto.KeyObject): JwtError | true {
        // If we are given a string then it is a jwt. Parse it and validate it.
        const token = typeof jwt === 'string' ? this.decode(jwt) : jwt;
        if (token instanceof JwtError) return token;

        // Check if token has expired and not before date.
        const now = new Date();
        if (token.payload.exp < now) return new JwtError('Token expired');
        if (token.payload.nbf && token.payload.nbf > now) return new JwtError('Token not active');
        if (token.header.alg !== expectedHeader.alg) return new JwtError('Unexpected algorithm');
        // Verify the header and payload claims.
        if (!this.hasSubset(token.header, expectedHeader)) return new JwtError('Invalid header');
        if (!this.hasSubset(token.payload, expectedPayload)) return new JwtError('Invalid payload');
        // Verify the algorithm.
        const algorithm = token.header.alg;
        if (!Object.hasOwn(Hashes, algorithm)) return new JwtError('Unknown algorithm');
        if (!token.secured || !token.signature) return new JwtError('Missing signature');

        // Verify the signature.
        try {
            const digest: JwtDigest = Hashes[algorithm];
            const signature = Buffer.from(token.signature, 'base64url');
            const isValid = crypto.verify(digest.alg, Buffer.from(token.secured, 'utf-8'), { ...digest.options, key: publicKey }, signature);
            return isValid ? true : new JwtError('Invalid signature');
        } catch (error: unknown) {
            return new JwtError('Invalid signature', error as Error);
        }
    }

    /**
     * Checks if `obj` has all the properties of `subset` and their values are equal.
     * Uses strict equality (===) for primitive values; objects/arrays are compared by reference.
     * For deep equality of nested objects, use a library like lodash.isEqual.
     *
     * @param obj - The object to check (must contain all keys from subset).
     * @param subset - The object whose properties must exist in obj with matching values.
     * @returns true if obj has every key from subset and each value is equal.
     *
     * @example
     * hasSubset({ a: 1, b: 2, c: 3 }, { a: 1, b: 2 }) // true
     * hasSubset({ a: 1, b: 2 }, { a: 1, b: 2, c: 3 }) // false (missing c)
     * hasSubset({ a: 1, b: 2 }, { a: 1, b: 99 })     // false (b differs)
     */
    static hasSubset<T extends object>(obj: T, subset: object): boolean {
        for (const key of Object.keys(subset)) {
            if (!Object.hasOwn(obj, key)) return false;
            if ((obj as Record<string, unknown>)[key] !== (subset as Record<string, unknown>)[key]) return false;
        }
        return true;
    }
}
