import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import express from 'express';
import { DEFAULT_SERVER_PORT, type HealthResponse } from '@jarvis/shared';

const port = Number(process.env.JW_PORT ?? DEFAULT_SERVER_PORT);
const tlsPrefix = new URL('../../.data/tls/server', import.meta.url);
const keyUrl = new URL(`${tlsPrefix}-key.pem`);
const certUrl = new URL(`${tlsPrefix}-cert.pem`);

const app = express();

app.get('/api/health', (_req, res) => {
    const body: HealthResponse = { status: 'ok', version: '2.0.0' };
    res.json(body);
});

// Serve over TLS when the certificate files exist, otherwise plain HTTP.
const tls = fs.existsSync(keyUrl) && fs.existsSync(certUrl);
const server = tls ? https.createServer({ key: fs.readFileSync(keyUrl), cert: fs.readFileSync(certUrl) }, app) : http.createServer(app);

server.listen(port, () => console.log(`Jarvis server listening on ${tls ? 'https' : 'http'}://localhost:${port}`));
