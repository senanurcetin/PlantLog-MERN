import axios from 'axios';
import { useAuthStore } from '../store/authStore';

// Create Axios Instance
const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5000/api',
    // The session JWT is an HttpOnly, SameSite=Strict cookie set by the API.
    withCredentials: true,
    headers: {
        'Content-Type': 'application/json',
    },
});

const SAFE_METHODS = new Set(['get', 'head', 'options']);

// Request Interceptor: attach the anti-CSRF header to state-changing requests.
api.interceptors.request.use(
    (config) => {
        const auth = useAuthStore.getState();
        // Keep the originating session identity local to the request config;
        // no browser-visible header or server-side session marker is needed.
        (config as typeof config & { _plantlogSessionEpoch?: number })._plantlogSessionEpoch =
            auth.sessionEpoch;
        const path = String(config.url || '');
        // Public login/registration must not accidentally carry a former session.
        const publicAuth = /^\/auth\/(?:login|register)(?:\?|$)/.test(path);
        const method = String(config.method || 'get').toLowerCase();
        if (auth.csrfToken && !publicAuth && !SAFE_METHODS.has(method)) {
            config.headers.set('X-CSRF-Token', auth.csrfToken);
        } else {
            config.headers.delete('X-CSRF-Token');
        }
        // Never send a bearer from the browser; the cookie carries the session.
        config.headers.delete('Authorization');
        return config;
    },
    (error) => {
        return Promise.reject(error);
    }
);

// Response Interceptor: Handle global errors like 401 Unauthorized
api.interceptors.response.use(
    (response) => {
        return response;
    },
    (error) => {
        // An earlier 401 must not log out a different/newer session.
        // Only a request sent during the currently active session can expire it.
        const requestUrl = String(error.config?.url || '');
        const isPublicAuth = /^\/auth\/(?:login|register)(?:\?|$)/.test(requestUrl);
        const active = useAuthStore.getState();
        if (error.response?.status === 401 && !isPublicAuth && active.isAuthenticated &&
            error.config?._plantlogSessionEpoch === active.sessionEpoch) {
            useAuthStore.getState().logout();
            // ProtectedRoute redirects; avoid a hard reload and stale-page flash.
        }
        return Promise.reject(error);
    }
);

export default api;
