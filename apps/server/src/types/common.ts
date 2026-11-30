import z from 'zod';

/** A record ID: a positive integer. */
export const IdSchema = z.int().positive();

export type Id = z.infer<typeof IdSchema>;

/** An ID from a URL path param: a string, so it's coerced to a number first. */
export const IdParamSchema = z.coerce.number().pipe(IdSchema);

/** The request context: who is making the call. Set by the authentication middleware once there is one. */
export interface RequestContext {
    userId?: Id;
}
