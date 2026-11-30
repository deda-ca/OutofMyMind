import { ref } from 'vue';
import { Events, type UserProfile } from '@jarvis/api';
import { api } from './api/index.ts';

/** Where a sign-in goes when it wasn't started by a page that needs one. */
export const HOME_PATH = '/assistant/conversation';

/** The signed-in user, or null. Kept in step with the API client's `auth.authenticated` and `auth.loggedOut` events. */
export const user = ref<UserProfile | null>(null);

api.on(Events.authenticated, (profile) => {
    user.value = profile;
});
api.on(Events.loggedOut, () => {
    user.value = null;
});

/**
 * The signed-in user: the one already known, or the one the session cookie names (asks the server). Null when not
 * signed in. Asking again is cheap once the user is known.
 */
export async function loadUser(): Promise<UserProfile | null> {
    if (user.value) return user.value;
    try {
        return await api.auth.getProfile();
    } catch {
        return null;
    }
}

/**
 * Where to go after signing in: the `redirect` query when it is a path on this site, else home. Anything else (another
 * site, `//host`, a backslash trick, a non-string) is ignored, so a sign-in link can't send someone elsewhere.
 */
export function safeRedirect(value: unknown): string {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return HOME_PATH;
    return value;
}

/** Initials for the avatar circle. */
export function initials(profile: Pick<UserProfile, 'firstName' | 'lastName' | 'email'>): string {
    const letters = `${profile.firstName[0] ?? ''}${profile.lastName[0] ?? ''}`.toUpperCase();
    return letters || (profile.email[0] ?? '?').toUpperCase();
}
