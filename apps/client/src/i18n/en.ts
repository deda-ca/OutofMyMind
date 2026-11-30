/** The English catalog: the source of every key. Keys are `namespace.domain.leaf`. */
export default {
    api: {
        error: {
            unknown: 'Something went wrong. Please try again.',
            network: 'The server could not be reached.',
            validation: 'Some of the values are not valid.',
            badRequest: 'The request was not valid.',
            payloadTooLarge: 'The request is too large.'
        }
    },
    nav: {
        brand: { name: 'Jarvis' },
        theme: { toggle: 'Switch between light and dark' },
        language: { title: 'Language' },
        link: { admin: 'Admin', home: 'Home' }
    },
    ui: {
        sideNav: { expand: 'Show the menu labels', collapse: 'Show only the menu icons', version: 'Version' },
        placeholder: { lead: 'This screen is not built yet.' },
        notFound: { title: 'Page not found', lead: "That page doesn't exist.", back: 'Back to the admin' }
    },
    admin: {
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
