import express, { Application, NextFunction, Request, Response } from 'express';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Serve the built web app from the API process when FRONTEND_DIST_DIR is set
 * (the single-service public demo). Same origin means the HttpOnly
 * SameSite=Strict session cookie is first-party and no CORS is involved.
 * API paths are never answered with the app shell.
 */
export const resolveFrontendDist = (
    configured: string | undefined = process.env.FRONTEND_DIST_DIR,
): string | undefined => {
    if (configured === undefined || configured.trim() === '') return undefined;
    const dir = path.resolve(configured.trim());
    const index = path.join(dir, 'index.html');
    if (!existsSync(index) || !statSync(index).isFile()) {
        throw new Error('FRONTEND_DIST_DIR must contain a built index.html');
    }
    return dir;
};

export const mountFrontend = (app: Application, dir: string): void => {
    app.use(express.static(dir, {
        index: false,
        fallthrough: true,
        setHeaders: (res, filePath) => {
            // Vite fingerprints everything under /assets; the shell must revalidate.
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
                res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
        },
    }));
    const shell = path.join(dir, 'index.html');
    app.get(/^\/(?!api(?:\/|$)).*/, (req: Request, res: Response, next: NextFunction) => {
        if (!req.accepts('html')) {
            next();
            return;
        }
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(shell);
    });
};
