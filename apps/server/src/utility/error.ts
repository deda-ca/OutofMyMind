import crypto from 'node:crypto';

import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { z } from 'zod';

import type { Logger } from './logger.ts';
import type { LogModule } from '@jarvis/shared';

/** The HTTP status codes the API returns. */
export const StatusCode = {
    OK: 200,
    /** A record was created (or a message sent). */
    Created: 201,
    /** Validation or malformed request. */
    BadRequest: 400,
    /** Not signed in. */
    Unauthorized: 401,
    /** Signed in, but not allowed. */
    Forbidden: 403,
    /** Missing. */
    NotFound: 404,
    /** Duplicate or protected record. */
    Conflict: 409,
    /** Was there, and is gone for good (a run's undo, let go). */
    Gone: 410,
    /** The resource is locked (the Vault, until its passphrase is given). */
    Locked: 423,
    /** Request body too large. */
    PayloadTooLarge: 413,
    /** Well formed, but its content can't be used (e.g. a config file with errors). */
    UnprocessableEntity: 422,
    /** Rate limited. */
    TooManyRequests: 429,
    /** The disk lacks the room a request needs (e.g. a backup). */
    InsufficientStorage: 507,
    /** Unexpected server error. */
    ServerError: 500,
    /** A dependency (e.g. an AI engine) answered with an error. */
    BadGateway: 502,
    /** A dependency (e.g. a device) is unavailable. */
    ServiceUnavailable: 503,
    /** A dependency (e.g. an AI engine) did not answer in time. */
    GatewayTimeout: 504
} as const;

export type StatusCode = (typeof StatusCode)[keyof typeof StatusCode];

/**
 * One validation problem: zod's own issue, sent as is. Language independent apart from `message` (an English
 * fallback): the client translates by `code` with the issue's fields (e.g. `too_small` with `origin`, `minimum`,
 * `inclusive`). A custom check passes an i18n key as its message and values as `params`:
 * `.refine(check, { message: 'api.<domain>.<leaf>', params: { max: 100 } })`. See https://zod.dev/packages/core.
 */
export type AppErrorIssue = z.core.$ZodIssue;

/** Options for an AppError. */
export interface AppErrorOptions {
    /** Values for the i18n message, e.g. `{ max: 10 }`. */
    params?: Record<string, string | number>;
    /** Validation problems. */
    issues?: AppErrorIssue[];
    /** Extra data for the client. */
    data?: unknown;
    /** The underlying error. Logged, never sent to the client. */
    cause?: unknown;
}

/**
 * An error meant for the client: an HTTP status code and an i18n key (`api.<domain>.<leaf>`), never English text.
 * Thrown by models and handlers; turned into the response by `expressErrorHandler`.
 */
export class AppError<T = unknown> extends Error {
    readonly statusCode: StatusCode;
    readonly key: string;
    readonly params?: Record<string, string | number>;
    readonly issues?: AppErrorIssue[];
    readonly data?: T;
    /** Set on server errors (5xx) only: a unique ID, sent to the client and logged, to match a report to the log. */
    readonly id?: string;

    constructor(statusCode: StatusCode, key: string, options: AppErrorOptions = {}) {
        super(key, { cause: options.cause });
        this.name = 'AppError';
        this.statusCode = statusCode;
        this.key = key;
        this.params = options.params;
        this.issues = options.issues;
        this.data = options.data as T;
        if (statusCode >= 500) this.id = crypto.randomUUID();
    }

    /**
     * The body to send to the client: `response.json(appError.toClientResponse())`. Leaves out the message, stack and
     * cause, and cleans `params`, `issues` and `data` (see `toClientValue`) so no stack trace or error internals reach
     * the client. Not `toJSON()`, so logging an AppError (which also uses JSON.stringify) keeps its message, stack and
     * cause. Never send the AppError itself.
     */
    toClientResponse(): Record<string, unknown> {
        return {
            statusCode: this.statusCode,
            key: this.key,
            id: this.id,
            params: toClientValue(this.params),
            issues: toClientValue(this.issues),
            data: toClientValue(this.data)
        };
    }
}

/** A string that looks like a stack trace: a line starting with `at `, as V8 writes each frame. */
const STACK_TRACE = /\n\s+at\s/;

/**
 * A copy of `value` that is safe to send to the client: Errors, keys named `stack` and strings that look like a stack
 * trace are dropped; BigInts become strings; circular references become `"[Circular]"`.
 */
function toClientValue(value: unknown): unknown {
    // The chain of objects from the root down to the one being serialized, to detect cycles.
    const ancestors: object[] = [];
    const json = JSON.stringify(value, function (this: unknown, key: string, item: unknown) {
        if (item instanceof Error || key === 'stack') return undefined;
        if (typeof item === 'string' && STACK_TRACE.test(item)) return undefined;
        if (typeof item === 'bigint') return item.toString();
        if (typeof item !== 'object' || item === null) return item;
        // `this` is the object holding the current key; drop ancestors we've already left.
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(item)) return '[Circular]';
        ancestors.push(item);
        return item;
    });
    // Nothing left (e.g. `value` was undefined or an Error itself): leave the field out.
    return json === undefined ? undefined : JSON.parse(json);
}

/** Whether `error` is an AppError, optionally with the given status code. */
export function isAppError<T = unknown>(error: unknown, statusCode?: StatusCode): error is AppError {
    return error instanceof AppError && (statusCode === undefined || error.statusCode === statusCode);
}

/**
 * Converts any thrown value into an AppError with the right status code and key:
 * - AppError: one of ours; returned as is.
 * - Zod validation error (any zod flavor): 400 `api.error.validation`, with zod's issues.
 * - Request-body client error from `express.json()` (an http-error with a 4xx `status` and `expose: true`): 413
 *   `api.error.payloadTooLarge` for a body that's too large; 400 `api.error.badRequest` otherwise (malformed JSON,
 *   non-object body, unsupported charset or encoding).
 * - SyntaxError (e.g. `JSON.parse` of request data): 400 `api.error.badRequest`.
 * - Anything else wasn't generated by us: a server error, 500 `api.error.unknown` with an ID.
 * Every converted error keeps the original as `cause` (logged, never sent).
 */
export function toAppError(error: unknown): AppError {
    // Already ours.
    if (error instanceof AppError) {
        return error;
    }
    // Validation ($ZodError is the base of every zod flavor's error, e.g. classic and mini).
    else if (error instanceof z.core.$ZodError) {
        return new AppError(StatusCode.BadRequest, 'api.error.validation', { issues: error.issues, cause: error });
    }
    // Request-body client error. Checked before SyntaxError: body-parser's malformed-JSON error is also a SyntaxError.
    else if (isClientHttpError(error)) {
        if (error.status === StatusCode.PayloadTooLarge) return new AppError(StatusCode.PayloadTooLarge, 'api.error.payloadTooLarge', { cause: error });
        return new AppError(StatusCode.BadRequest, 'api.error.badRequest', { cause: error });
    }
    // Malformed data.
    else if (error instanceof SyntaxError) {
        return new AppError(StatusCode.BadRequest, 'api.error.badRequest', { cause: error });
    }
    // Anything else: a server error.
    else {
        return new AppError(StatusCode.ServerError, 'api.error.unknown', { cause: error });
    }
}

/** Whether `error` is an http-error (as Express middleware throws) for a client error: a 4xx `status` with `expose: true`. */
function isClientHttpError(error: unknown): error is { status: number; expose: true } {
    const { status, expose } = (error ?? {}) as { status?: unknown; expose?: unknown };
    return expose === true && typeof status === 'number' && status >= 400 && status < 500;
}

/**
 * The Express error handler: converts any error with `toAppError` and sends it as JSON with its status code.
 * - Client error (4xx): sent with its status and key; not logged.
 * - Server error (5xx): logged at `error` with the request, the user, the original error and the ID; sent with the ID only.
 * Register it last: `app.use(expressErrorHandler(logger))`.
 */
export function expressErrorHandler(logger: Logger): ErrorRequestHandler {
    return (error, request: express.Request, response: express.Response, _next: express.NextFunction) => {
        // Convert the error to an AppError with the right status code (see toAppError).
        const appError = toAppError(error);
        const isServerError = appError.statusCode >= StatusCode.ServerError;

        // Log a server error, or any error once the response has started (the client won't see it, so the log is
        // the only record). Include who made the call (once authenticated) and what it was. The original error is
        // logged with its stack trace.
        if (isServerError || response.headersSent) {
            const details = {
                id: appError.id,
                statusCode: appError.statusCode,
                key: appError.key,
                method: request.method,
                // A link token (docs/auth.md) opens a file for hours: never written to the log.
                url: request.originalUrl.replace(/([?&]token=)[^&#]*/g, '$1…'),
                userId: request.ctx?.userId,
                ip: request.ip,
                headersSent: response.headersSent,
                err: appError.cause ?? appError
            };
            if (isServerError) logger.error(details, 'Request failed');
            else logger.warn(details, 'Request failed after the response started');
        }

        // Too late to send an error response: close the connection so the client sees the response as incomplete.
        // (Not next(error): Express's default handler would print the error to the console again, outside the logger.)
        if (response.headersSent) return void response.destroy();

        // Send the error with its status code. toClientResponse() has only the key, ID and cleaned client fields, never a
        // stack trace. If sending fails (e.g. a getter in `data` throws), close the connection, so the error never falls
        // through to Express's default handler (which shows the stack trace outside production) and the client isn't
        // left waiting.
        try {
            response.status(appError.statusCode).json(appError.toClientResponse());
        } catch {
            // @note: we are not going to log the error since this can be used as a DDoS vector to overwhelm the server with errors to disk. The client can send a bad request and disconnect and this will trigger this code block.
            response.destroy();
        }
    };
}

/**
 * Listens for errors that escape everything else (`unhandledRejection`, `uncaughtException`) and logs them with an ID.
 * - Unhandled promise rejection: logged at `error` level; the process keeps running.
 * - Uncaught exception: logged at `fatal` level, then the logger is flushed and the process exits with code 1. Node
 *   can't safely continue after one (https://nodejs.org/api/process.html#warning-using-uncaughtexception-correctly).
 * Register once, as soon as the logger exists. Returns a function that removes the listeners.
 */
export function processErrorHandler(logger: Logger): () => void {
    // Logged as the server's (module `Server`); the root logger is still the one flushed before exiting.
    const log = logger.child({ module: 'Server' satisfies LogModule });
    const onRejection = (reason: unknown) => {
        log.error({ id: crypto.randomUUID(), err: reason }, 'Unhandled promise rejection');
    };
    const onException = (error: Error) => {
        log.fatal({ id: crypto.randomUUID(), err: error }, 'Uncaught exception; exiting');
        // Exit even if flushing fails, so the process never keeps running in an unknown state.
        const exit = () => process.exit(1);
        void logger.$shutdown().then(exit, exit);
    };
    process.on('unhandledRejection', onRejection);
    process.on('uncaughtException', onException);
    return () => {
        process.off('unhandledRejection', onRejection);
        process.off('uncaughtException', onException);
    };
}
