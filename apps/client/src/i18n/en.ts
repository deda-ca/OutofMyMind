/** The English catalog: the source of every key. Keys are `namespace.domain.leaf`. */
export default {
    api: {
        error: {
            unknown: 'Something went wrong. Please try again.',
            network: 'The server could not be reached.',
            validation: 'Some of the values are not valid.',
            badRequest: 'The request was not valid.',
            payloadTooLarge: 'The request is too large.',
            tooManyRequests: 'Too many requests. Please wait a while and try again.'
        },
        auth: {
            invalidCredentials: 'The email or password is not right.',
            accountLocked: 'Too many wrong passwords. Sign-in is locked for a while.',
            notSignedIn: 'You are not signed in.',
            invalidSession: 'Your sign-in has ended. Please sign in again.',
            missingToken: 'You are not signed in.',
            invalidToken: 'Your sign-in has ended. Please sign in again.',
            wrongPassword: 'The current password is not right.',
            signingKeyInvalid: 'The server cannot read its signing key.',
            signingFailed: 'The server could not sign you in. Please try again.'
        }
    },
    nav: {
        brand: { name: 'Jarvis' },
        theme: { toggle: 'Switch between light and dark' },
        language: { title: 'Language' },
        link: { admin: 'Admin', home: 'Home', account: 'Account', signIn: 'Sign in', signOut: 'Sign out' }
    },
    ui: {
        sideNav: { expand: 'Show the menu labels', collapse: 'Show only the menu icons', version: 'Version' },
        placeholder: { lead: 'This screen is not built yet.' },
        notFound: { title: 'Page not found', lead: "That page doesn't exist.", back: 'Back to the admin' }
    },
    auth: {
        signIn: { title: 'Sign in', welcome: 'Welcome back.', submit: 'Sign in' },
        field: { email: 'Email', password: 'Password', remember: 'Keep me signed in' }
    },
    admin: {
        account: {
            title: 'Account',
            lead: 'Your sign-in. Changing the password signs your other devices out.',
            currentPassword: 'Current password',
            newPassword: 'New password',
            confirmPassword: 'Confirm the new password',
            mismatch: 'The new passwords are not the same.',
            submit: 'Change password',
            changed: 'Your password was changed.'
        },
        home: { title: 'Admin', lead: 'Manage Jarvis from here.' },
        nav: {
            assistant: 'Assistant',
            system: 'System',
            conversations: 'Conversations',
            skills: 'Skills',
            devices: 'Devices',
            logs: 'Logs',
            config: 'Configuration',
            maintenance: 'Maintenance'
        },
        card: {
            conversations: 'What was said, and what Jarvis did about it.',
            skills: 'What Jarvis can do.',
            devices: 'The microphones and speakers that reach Jarvis.',
            logs: 'What the server has been doing.',
            config: "The server's settings.",
            maintenance: 'Backups, updates and health.'
        },
        status: { title: 'Server', online: 'Online', offline: 'Offline', checking: 'Checking…', version: 'Version', environment: 'Environment', uptime: 'Uptime' }
    }
} as const;
