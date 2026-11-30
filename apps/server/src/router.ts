import fs from 'node:fs';
import { Router, type Request, type Response } from 'express';

import type { HealthResponse } from '@jarvis/shared';
import type { Config } from './config.ts';
import type { Logger } from './utility/index.ts';
import type { Model } from './models/index.ts';

/** Reads a JSON file relative to this file, so it doesn't depend on the working directory. Null when it's missing. */
function readJson(relativePath: string): Record<string, unknown> | null {
    const file = new URL(relativePath, import.meta.url);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** The server package version (apps/server/package.json). */
export const version = readJson('../package.json')!.version as string;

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

        // Basic health check.
        router.get('/health', this.healthCheck);
        // The server's info.
        router.get('/system/info', this.systemInfo);

        return router;
    }

    /** GET /health */
    private healthCheck = (_request: Request, response: Response): void => {
        const body: HealthResponse = { status: 'ok', version };
        response.json(body);
    };

    /** GET /system/info */
    private systemInfo = (_request: Request, response: Response): void => {
        response.json(this.model.system.info());
    };
}
