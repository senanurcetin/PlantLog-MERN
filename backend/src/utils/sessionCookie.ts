import { createHmac, timingSafeEqual } from 'node:crypto';
import { CookieOptions, Request, Response } from 'express';
import { getJwtSecret } from './jwtSecret';
import { getTokenLifetimeSeconds } from './generateToken';

/**
 * Browser sessions (#60): the signed JWT travels in an HttpOnly cookie that
 * page scripts cannot read. Because browsers attach cookies automatically,
 * every state-changing cookie request must also carry a CSRF token in a
 * custom header. Bearer clients (scripts, integration tests) are unchanged
 * and are not CSRF-prone: a cross-site page cannot set Authorization.
 */
export const SESSION_COOKIE = 'plantlog_session';
export const CSRF_HEADER = 'x-csrf-token';
const SESSION_COOKIE_PATH = '/api';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Secure is the default. Plain-HTTP cookies are an explicit local opt-out
 * and are refused in production.
 */
export const resolveCookieSecure = (
    value: string | undefined = process.env.SESSION_COOKIE_SECURE,
    environment: string | undefined = process.env.NODE_ENV,
): boolean => {
    if (value === undefined || value === '' || value === 'true') return true;
    if (value === 'false') {
        if (environment === 'production') {
            throw new Error('SESSION_COOKIE_SECURE=false is not allowed in production');
        }
        return false;
    }
    throw new Error('SESSION_COOKIE_SECURE must be "true" or "false"');
};

export const sessionCookieOptions = (): CookieOptions => ({
    httpOnly: true,
    secure: resolveCookieSecure(),
    // Strict: the cookie is never sent on cross-site navigations or requests.
    sameSite: 'strict',
    path: SESSION_COOKIE_PATH,
    maxAge: getTokenLifetimeSeconds() * 1000,
});

export const setSessionCookie = (res: Response, token: string): void => {
    res.cookie(SESSION_COOKIE, token, sessionCookieOptions());
};

export const clearSessionCookie = (res: Response): void => {
    const { maxAge: _ignored, ...options } = sessionCookieOptions();
    res.clearCookie(SESSION_COOKIE, options);
};

/** Minimal, bounded Cookie header parser; no extra dependency needed. */
export const readCookie = (header: string | undefined, name: string): string | undefined => {
    if (!header || header.length > 8192) return undefined;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index < 0) continue;
        if (part.slice(0, index).trim() !== name) continue;
        const raw = part.slice(index + 1).trim();
        try {
            return decodeURIComponent(raw);
        } catch {
            return undefined;
        }
    }
    return undefined;
};

export const readSessionCookie = (req: Request): string | undefined =>
    readCookie(req.headers.cookie, SESSION_COOKIE);

/**
 * The CSRF token is bound to the account and its session version, so it is
 * invalidated by logout (version bump) and differs between accounts. It is
 * an HMAC, so it cannot be derived without the server secret.
 */
export const csrfTokenFor = (userId: string, tokenVersion: number): string =>
    createHmac('sha256', getJwtSecret())
        .update(`plantlog-csrf-v1:${userId}:${tokenVersion}`)
        .digest('base64url');

export const isValidCsrfToken = (
    provided: unknown, userId: string, tokenVersion: number,
): boolean => {
    if (typeof provided !== 'string' || provided.length === 0 || provided.length > 128) {
        return false;
    }
    const expected = Buffer.from(csrfTokenFor(userId, tokenVersion));
    const actual = Buffer.from(provided);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
};

export const requiresCsrf = (method: string): boolean => !SAFE_METHODS.has(method.toUpperCase());
