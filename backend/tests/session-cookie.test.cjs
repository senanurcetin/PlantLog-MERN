const test = require('node:test');
const assert = require('node:assert/strict');
const {
    readCookie, resolveCookieSecure, csrfTokenFor, isValidCsrfToken,
    requiresCsrf, sessionCookieOptions, SESSION_COOKIE,
} = require('../dist/utils/sessionCookie.js');
const generateToken = require('../dist/utils/generateToken.js').default;
const User = require('../dist/models/User.js').default;
const { protect } = require('../dist/middlewares/authMiddleware.js');

const SECRET = 'ci-disposable-test-key-not-used-outside-local-ci-12345';

function withSecret(fn) {
    return async (t) => {
        const previous = process.env.JWT_SECRET;
        process.env.JWT_SECRET = SECRET;
        try { await fn(t); } finally {
            if (previous === undefined) delete process.env.JWT_SECRET;
            else process.env.JWT_SECRET = previous;
        }
    };
}

test('cookie parser reads only the named cookie and is bounded', () => {
    assert.equal(readCookie('a=1; plantlog_session=abc.def; b=2', SESSION_COOKIE), 'abc.def');
    assert.equal(readCookie('plantlog_session_x=1', SESSION_COOKIE), undefined);
    assert.equal(readCookie(undefined, SESSION_COOKIE), undefined);
    assert.equal(readCookie('plantlog_session=%E0%A4%A', SESSION_COOKIE), undefined);
    assert.equal(readCookie('plantlog_session=' + 'x'.repeat(9000), SESSION_COOKIE), undefined);
});

test('session cookie is HttpOnly, SameSite=Strict, Secure by default and API-scoped', () => {
    const previous = process.env.SESSION_COOKIE_SECURE;
    delete process.env.SESSION_COOKIE_SECURE;
    try {
        const options = sessionCookieOptions();
        assert.equal(options.httpOnly, true);
        assert.equal(options.sameSite, 'strict');
        assert.equal(options.secure, true);
        assert.equal(options.path, '/api');
        assert.equal(options.maxAge, 8 * 3600 * 1000);
    } finally {
        if (previous !== undefined) process.env.SESSION_COOKIE_SECURE = previous;
    }
});

test('plain-HTTP cookies are an explicit local opt-out only', () => {
    assert.equal(resolveCookieSecure(undefined, 'production'), true);
    assert.equal(resolveCookieSecure('true', 'production'), true);
    assert.equal(resolveCookieSecure('false', 'development'), false);
    assert.throws(() => resolveCookieSecure('false', 'production'), /not allowed in production/);
    assert.throws(() => resolveCookieSecure('yes', 'development'), /must be "true" or "false"/);
});

test('CSRF tokens are bound to account and session version', withSecret(() => {
    const token = csrfTokenFor('user-a', 3);
    assert.equal(isValidCsrfToken(token, 'user-a', 3), true);
    assert.equal(isValidCsrfToken(token, 'user-a', 4), false, 'logout must invalidate');
    assert.equal(isValidCsrfToken(token, 'user-b', 3), false, 'other accounts differ');
    for (const bad of [undefined, '', 'x'.repeat(200), ['array'], token.slice(1)]) {
        assert.equal(isValidCsrfToken(bad, 'user-a', 3), false);
    }
    assert.equal(requiresCsrf('GET'), false);
    assert.equal(requiresCsrf('head'), false);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(requiresCsrf(method), true);
}));

function runProtect({ method = 'GET', headers = {} }) {
    return new Promise((resolve) => {
        const req = { method, headers };
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; } };
        protect(req, res, (error) => resolve({ req, res, error }));
    });
}

test('protect accepts cookie sessions and requires CSRF for cookie writes only',
    withSecret(async (t) => {
        const user = {
            id: 'synthetic-user', _id: 'synthetic-user', isActive: true,
            tokenVersion: 2, role: 'operator',
        };
        const original = User.findById;
        User.findById = () => ({ select: async () => user });
        t.after(() => { User.findById = original; });
        const jwtToken = generateToken('synthetic-user', 2, 'operator');
        const cookie = `${SESSION_COOKIE}=${jwtToken}`;

        const read = await runProtect({ headers: { cookie } });
        assert.equal(read.error, undefined);
        assert.equal(read.req.authTransport, 'cookie');

        const noCsrf = await runProtect({ method: 'POST', headers: { cookie } });
        assert.equal(noCsrf.res.statusCode, 403);
        assert.match(noCsrf.error.message, /CSRF/);

        const wrongCsrf = await runProtect({ method: 'DELETE',
            headers: { cookie, 'x-csrf-token': csrfTokenFor('synthetic-user', 1) } });
        assert.equal(wrongCsrf.res.statusCode, 403);

        const write = await runProtect({ method: 'POST',
            headers: { cookie, 'x-csrf-token': csrfTokenFor('synthetic-user', 2) } });
        assert.equal(write.error, undefined);

        const bearer = await runProtect({ method: 'POST',
            headers: { authorization: 'Bearer ' + jwtToken } });
        assert.equal(bearer.error, undefined, 'bearer clients are not CSRF-prone');
        assert.equal(bearer.req.authTransport, 'bearer');

        // A malformed Authorization header is rejected, not silently replaced
        // by the ambient cookie.
        const malformed = await runProtect({ headers: { authorization: 'Basic x', cookie } });
        assert.equal(malformed.res.statusCode, 401);

        const none = await runProtect({});
        assert.equal(none.res.statusCode, 401);

        user.tokenVersion = 3; // revoked by logout
        const revoked = await runProtect({ headers: { cookie } });
        assert.equal(revoked.res.statusCode, 401);
    }));
