// The Browser module's text (docs/modules.md, Its text): the client puts it under `module.browser`. English only, as the rest.

export default {
    open: 'Open',
    openHint: 'Open the browser: to sign in to your accounts, or to use it yourself. Jarvis uses the same one.',
    signIn: 'Sign in',
    signInHint:
        'Open the browser for you to sign in to your accounts, with Jarvis not driving it: some sites (Google) refuse to sign in to a browser that is being driven. Close its window when you are done; Jarvis then uses it signed in.',
    signingIn: 'Open for you to sign in, without Jarvis. Close its window when you are done; Jarvis waits until then.',
    close: 'Close',
    closeHint: 'Close the browser. Your sign-ins are kept; it opens again when Jarvis needs it.',
    downloading: 'Downloading Chromium… {percent}%. A few hundred MB, once.',
    closed: 'Closed. It opens when Jarvis needs it, or with Open.',
    openShown: 'Open, in its own window.',
    openHidden: 'Open, without a window (no screen here).',
    missingLibraries: 'Chromium can’t start: this machine lacks libraries it needs. Run {command}, then Open.',
    webdriverOff: 'Sites aren’t told it is driven by Jarvis (modules.browser.webdriver is off).',
    keepOpen: 'Kept open when Jarvis stops (modules.browser.keepOpen): while it is, any program on this machine can drive it, with your signed-in accounts.'
} as const;
