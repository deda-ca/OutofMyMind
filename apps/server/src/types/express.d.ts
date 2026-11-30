import type { RequestContext } from './common.ts';

// Adds the server's own fields to Express's Request. Augments express-serve-static-core, where Request is defined, so
// the fields are on `express.Request` and on the request every handler and middleware receives.
declare module 'express-serve-static-core' {
    interface Request {
        /** The request context: who is calling. Unset on public routes. */
        ctx?: RequestContext;
    }
}
