import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

interface User {
    _id: string;
    name: string;
    email: string;
    role: string;
}

interface AuthState {
    user: User | null;
    /**
     * Anti-CSRF token for state-changing requests. The session JWT itself
     * lives only in an HttpOnly cookie that page scripts cannot read (#60).
     */
    csrfToken: string | null;
    isAuthenticated: boolean;
    /** Increments for each login, account switch or logout. */
    sessionEpoch: number;
    setCredentials: (user: User, csrfToken: string) => void;
    logout: () => void;
}

// Drop legacy credentials on first load: older builds kept the bearer JWT in
// localStorage or sessionStorage. Version-bound server tokens issued by older
// builds are also rejected during verification.
if (typeof window !== 'undefined') {
    try { window.localStorage.removeItem('auth-storage'); } catch { /* storage blocked */ }
    try {
        const stored = window.sessionStorage.getItem('auth-storage');
        if (stored && JSON.parse(stored)?.state?.token !== undefined) {
            window.sessionStorage.removeItem('auth-storage');
        }
    } catch { /* storage blocked or unparsable */ }
}

/** Keep only UI profile fields; never persist a token that an API returned. */
const profileOf = (user: User): User => ({
    _id: user._id, name: user.name, email: user.email, role: user.role,
});

export const useAuthStore = create<AuthState>()(
    persist(
        (set) => ({
            user: null,
            csrfToken: null,
            isAuthenticated: false,
            sessionEpoch: 0,
            setCredentials: (user, csrfToken) => set((state) => ({
                user: profileOf(user), csrfToken, isAuthenticated: true,
                sessionEpoch: state.sessionEpoch + 1,
            })),
            logout: () => {
                set((state) => ({
                    user: null, csrfToken: null, isAuthenticated: false,
                    sessionEpoch: state.sessionEpoch + 1,
                }));
                // Persisted credentials must not remain after explicit sign-out.
                if (typeof sessionStorage !== 'undefined') {
                    sessionStorage.removeItem('auth-storage');
                }
            },
        }),
        {
            name: 'auth-storage',
            // Tab-scoped UI state only: profile, sign-in flag and CSRF token.
            // No bearer JWT is stored anywhere readable by page scripts.
            storage: createJSONStorage(() => sessionStorage),
            partialize: ({ user, csrfToken, isAuthenticated }) => ({
                user, csrfToken, isAuthenticated,
            }),
        }
    )
);
