import fs from 'node:fs';
import rateLimit, { type Options as RateLimitOptions } from 'express-rate-limit';
import { Router, type Request, type Response, type NextFunction } from 'express';

import type { HealthResponse } from '@jarvis/shared';
import { DEFAULT_RATE_LIMITS, type Config, type RateLimitName } from './config.ts';
import { type Logger, AppError, StatusCode } from './utility/index.ts';
import type { Model } from './models/index.ts';

/** Reads a JSON file relative to this file, so it doesn't depend on the working directory. Null when it's missing. */
function readJson(relativePath: string): Record<string, unknown> | null {
    const file = new URL(relativePath, import.meta.url);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** The server package version (apps/server/package.json). */
export const version = readJson('../package.json')!.version as string;

/**
 * What's deployed: written to build.json beside package.json by the deploy script. In a checkout there's no build.json,
 * so the repository version comes from the root package.json and the commit is unknown.
 */
const build = (readJson('../build.json') ?? { repoVersion: readJson('../../../package.json')?.version ?? null, commit: null, builtAt: null }) as Pick<
    HealthResponse,
    'repoVersion' | 'commit' | 'builtAt'
>;

/** The path the session cookie is sent on: only the auth routes need it. */
const SESSION_COOKIE_PATH = '/api/v1/auth/';

/** This router class contains all the routes for the api server. */
export class Routes {
    private readonly logger: Logger;
    private readonly config: Config;
    private readonly model: Model;

    /** Creates a new router. */
    constructor(params: { logger: Logger; config: Config; model: Model }) {
        this.logger = params.logger.child({ module: 'Routes' });
        this.config = params.config;
        this.model = params.model;
    }

    /** Build the router and return it. It is mounted at `/api/v1`. */
    public getRouter(): Router {
        const router = Router();

        // Public.
        router.get('/health', this.healthCheck);

        // Auth. The session is the cookie, so these need no token. One limiter, so its counts are its own.
        const authLimiter = this.rateLimiter('auth');
        router.post('/auth/sign-in', authLimiter, this.auth.signIn);
        router.delete('/auth/sign-out', this.auth.signOut);
        router.get('/auth/profile', this.auth.profile);
        router.get('/auth/refresh', authLimiter, this.auth.refresh);

        // Everything below needs the signed-in user's access token (`Authorization: Bearer <jwt>`). There is one user,
        // who is the admin: no roles or permissions to check.
        const authed = Router();
        authed.use(this.authenticate);
        router.use(authed);

        authed.put('/auth/password', this.auth.changePassword);
        authed.get('/system/info', this.system.info);

        return router;
    }

    /** GET /system/info */
    private systemInfo = (_request: Request, response: Response): void => {
        response.json(this.model.system.info());
    };

    /** GET /health */
    private healthCheck = (_request: Request, response: Response): void => {
        const body: HealthResponse = { status: 'ok', version, repoVersion: build.repoVersion, commit: build.commit, builtAt: build.builtAt };
        response.json(body);
    };

    /**
     * Requires a valid access token and sets `request.ctx` (the user and session). Throws `401` otherwise. Mounted once
     * on the router of every route that needs a user, so a route can't forget it.
     */
    authenticate = async (request: Request, _response: Response, next: NextFunction): Promise<void> => {
        request.ctx = await this.model.auth.authenticate(request.headers.authorization);
        next();
    };

    /** The auth routes' handlers (docs/auth.md). */
    private readonly auth = {
        /** POST /auth/sign-in: `{ email, password, rememberMe? }`. Sets the session cookie and returns the profile. */
        signIn: async (request: Request, response: Response): Promise<void> => {
            const { sessionId, session, profile } = await this.model.auth.signIn(request.body, request.ip ?? '', request.get('user-agent') ?? '');
            // Remember me keeps the cookie until the session expires; otherwise it ends with the browser.
            this.setSessionCookie(response, sessionId, request.body?.rememberMe === true ? session.expireAt : undefined);
            response.json({ success: true, profile });
        },

        /** DELETE /auth/sign-out: ends the session and clears the cookie. */
        signOut: async (request: Request, response: Response): Promise<void> => {
            await this.model.auth.signOut(this.sessionCookie(request));
            this.clearSessionCookie(response);
            response.json({ success: true });
        },

        /** GET /auth/profile: the signed-in user, from the cookie. `401` when not signed in. */
        profile: async (request: Request, response: Response): Promise<void> => {
            response.json(await this.model.auth.profile(this.sessionCookie(request)));
        },

        /** GET /auth/refresh: an access token for the session in the cookie. */
        refresh: async (request: Request, response: Response): Promise<void> => {
            const { jwt } = await this.model.auth.refresh(this.sessionCookie(request), request.get('user-agent') ?? '');
            response.json({ success: true, jwt });
        },

        /** PUT /auth/password: `{ currentPassword, newPassword }`. */
        changePassword: async (request: Request, response: Response): Promise<void> => {
            await this.model.auth.changePassword(request.ctx!, request.body);
            response.json({ success: true });
        }
    };

    /** The system routes' handlers. */
    private readonly system = {
        /** GET /system/info */
        info: (_request: Request, response: Response): void => {
            response.json(this.model.system.info());
        }
    };

    ///////////////////////////////////
    // Helpers
    ///////////////////////////////////

    /** The session id in the cookie, if any. */
    private sessionCookie(request: Request): string | undefined {
        const value: unknown = request.cookies?.[this.config.auth.token.refreshTokenCookieName];
        return typeof value === 'string' ? value : undefined;
    }

    /** Whether the browser sees HTTPS: the server's own TLS, or a proxy in front of it that ends TLS. */
    private get secureCookie(): boolean {
        return this.config.tls || this.config.trustProxy !== false;
    }

    private setSessionCookie(response: Response, sessionId: string, expires?: Date): void {
        response.cookie(this.config.auth.token.refreshTokenCookieName, sessionId, { httpOnly: true, secure: this.secureCookie, sameSite: 'strict', path: SESSION_COOKIE_PATH, expires });
    }

    private clearSessionCookie(response: Response): void {
        response.clearCookie(this.config.auth.token.refreshTokenCookieName, { httpOnly: true, secure: this.secureCookie, sameSite: 'strict', path: SESSION_COOKIE_PATH });
    }

    /** A rate limiter from the config's `rateLimit` section (`limit: 0` is none): per IP address, then `429 api.error.tooManyRequests`. */
    private rateLimiter(name: RateLimitName, options: Partial<Pick<RateLimitOptions, 'keyGenerator' | 'skipSuccessfulRequests' | 'skipFailedRequests'>> = {}) {
        const { limit, window } = this.config.rateLimit[name] ?? DEFAULT_RATE_LIMITS[name];
        if (limit === 0) return (_request: Request, _response: Response, next: NextFunction) => next();
        return rateLimit({
            windowMs: window,
            limit,
            ...options,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            handler: (_request, _response, next) => next(new AppError(StatusCode.TooManyRequests, 'api.error.tooManyRequests'))
        });
    }
}
