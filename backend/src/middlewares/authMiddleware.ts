import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import User, { IUser } from '../models/User';
import { getJwtSecret } from '../utils/jwtSecret';
import { tokenIssuer, tokenAudience } from '../utils/generateToken';
import { canManageAssets } from '../utils/authorization';
import {
    CSRF_HEADER, isValidCsrfToken, readSessionCookie, requiresCsrf,
} from '../utils/sessionCookie';

export interface AuthRequest extends Request {
    user?: IUser;
    /** How this request authenticated: API bearer or browser session cookie. */
    authTransport?: 'bearer' | 'cookie';
}

export const protect = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    // An explicit Authorization header always wins. A bearer header is never
    // attached automatically by a browser, so it needs no CSRF token.
    const authorization = req.headers.authorization;
    const match = /^Bearer (\S+)$/.exec(authorization || '');
    let token: string | undefined;
    let transport: 'bearer' | 'cookie';
    if (authorization !== undefined) {
        if (!match) {
            res.status(401);
            next(new Error('Not authorized, no valid bearer token'));
            return;
        }
        token = match[1];
        transport = 'bearer';
    } else {
        token = readSessionCookie(req);
        transport = 'cookie';
    }
    if (!token) {
        res.status(401);
        next(new Error('Not authorized, no session'));
        return;
    }
    try {
        const decoded = jwt.verify(token, getJwtSecret(), {
            algorithms: ['HS256'], issuer: tokenIssuer, audience: tokenAudience,
        });
        if (typeof decoded === 'string' || typeof decoded.id !== 'string' ||
            !Number.isSafeInteger(decoded.ver) || decoded.ver < 0 ||
            !['operator', 'supervisor', 'admin'].includes(decoded.role)) {
            throw new Error('Invalid token payload');
        }
        const user = await User.findById(decoded.id).select('-password');
        // Reject stale, pre-migration and role-mismatched credentials even if
        // their signature and expiry are valid. Read the role/version fresh
        // from MongoDB on each protected request; no in-memory token allowlist.
        if (!user || !user.isActive || user.tokenVersion !== decoded.ver ||
            user.role !== decoded.role) {
            res.status(401);
            next(new Error('Not authorized, account unavailable'));
            return;
        }
        // Cookies are ambient credentials: writes must prove same-origin intent.
        if (transport === 'cookie' && requiresCsrf(req.method) &&
            !isValidCsrfToken(req.headers[CSRF_HEADER], user.id, user.tokenVersion)) {
            res.status(403);
            next(new Error('Missing or invalid CSRF token'));
            return;
        }
        req.user = user;
        req.authTransport = transport;
        next();
    } catch {
        res.status(401);
        next(new Error('Not authorized, token failed'));
    }
};

export const admin = (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (req.user?.role === 'admin') {
        next();
    } else {
        res.status(403);
        next(new Error('Not authorized as an admin'));
    }
};

/** Asset status and metadata changes require privileged maintenance roles. */
export const assetManager = (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!canManageAssets(req.user?.role)) {
        res.status(403);
        next(new Error('Supervisor or administrator role required'));
        return;
    }
    next();
};
