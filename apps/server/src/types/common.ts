import z from 'zod';

/** A record ID: a positive integer. */
export const IdSchema = z.int().positive();

export type Id = z.infer<typeof IdSchema>;

/**
 * A date. In memory it is a `Date`; in JSON (the database file, an API body) it is an ISO 8601 string. Use it for every
 * date field in a schema: `schema.decode(json)` turns the strings into `Date`s (and rejects a bad one), and
 * `schema.encode(value)` turns them back. That is how the database stores and restores records with no conversion code
 * of its own.
 */
export const IsoDate = z.codec(z.iso.datetime(), z.date(), {
    decode: (text) => new Date(text),
    encode: (date) => date.toISOString()
});

/** An ID from a URL path param: a string, so it's coerced to a number first. */
export const IdParamSchema = z.coerce.number().pipe(IdSchema);

/** The request context: who is making the call. Set by `authenticate` on every route that needs a signed-in user. */
export interface RequestContext {
    /** The signed-in user. */
    userId: Id;
    /** The session the access token was issued for. */
    sessionId: Id;
    /** When the access token expires: a long-lived response (the live log stream) ends then. */
    expireAt: Date;
}
