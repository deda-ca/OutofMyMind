<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { AccountListView, AccountView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { onScreenEvent } from '../../alerts.ts';
import { t } from '../../i18n/index.ts';
import { useScreen } from '../../screen.ts';
import { formatWhen } from './common/maintenance.ts';
import { accountScreen, asksLine, scopesLine } from './common/account.ts';

/**
 * System → Accounts (docs/accounts.md): the Google accounts connected, with Connect again and Disconnect; Connect, which
 * opens Google's page (in Jarvis's browser, or a new tab here), and while it waits, a box for the address from another
 * device. Without `accounts.google`, the steps to set it up.
 */
const view = ref<AccountListView | null>(null);
const error = ref('');
const notice = ref('');
const busy = ref(false);
/** Where this screen's Connect opened Google's page: Jarvis's browser, or a tab here. */
const openedIn = ref<'browser' | 'tab' | null>(null);
const address = ref('');

const SETUP_CONFIG = `"accounts": {
    "google": {
        "clientId": "\${JARVIS_GOOGLE_CLIENT_ID}",
        "clientSecret": "\${JARVIS_GOOGLE_CLIENT_SECRET}"
    }
}`;

useScreen(() => (view.value ? accountScreen(view.value) : null));

async function load(): Promise<void> {
    try {
        view.value = await api.account.list();
        if (!view.value.signIn) openedIn.value = null;
        error.value = '';
    } catch (e) {
        error.value = errorMessage(e);
    }
}

/** Runs one action, its failure shown. */
async function run(action: () => Promise<void>): Promise<void> {
    busy.value = true;
    error.value = '';
    notice.value = '';
    try {
        await action();
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        busy.value = false;
        await load();
    }
}

/** Starts a sign-in: Jarvis's browser opens Google's page, or a new tab here does. */
function connect(account?: AccountView): Promise<void> {
    return run(async () => {
        const started = await api.account.connect({ provider: 'google', ...(account ? { account: account.id } : {}) });
        address.value = '';
        if (started.opened) openedIn.value = 'browser';
        else {
            window.open(started.url, '_blank', 'noopener');
            openedIn.value = 'tab';
        }
    });
}

function finish(): Promise<void> {
    const signIn = view.value?.signIn;
    if (!signIn || !address.value.trim()) return Promise.resolve();
    return run(async () => {
        await api.account.finish(signIn.id, address.value.trim());
        address.value = '';
        notice.value = t('system.account.connected');
    });
}

function cancel(): Promise<void> {
    const signIn = view.value?.signIn;
    return signIn ? run(async () => void (await api.account.cancel(signIn.id))) : Promise.resolve();
}

function disconnect(account: AccountView): Promise<void> {
    if (!window.confirm(t('system.account.disconnectConfirm', { email: account.email }))) return Promise.resolve();
    return run(async () => {
        const { revoked } = await api.account.disconnect(account.id);
        if (!revoked) notice.value = t('system.account.notRevoked');
    });
}

async function copyPage(): Promise<void> {
    const url = view.value?.signIn?.url;
    if (url) await navigator.clipboard?.writeText(url).catch(() => undefined);
}

function usedBy(account: AccountView): string {
    return account.modules.length ? t('system.account.usedBy', { modules: account.modules.map((module) => `${module.icon} ${module.name}`).join(', ') }) : t('system.account.usedByNone');
}

function when(account: AccountView): string {
    const used = account.usedAt ? t('system.account.usedAt', { when: formatWhen(account.usedAt) }) : t('system.account.neverUsed');
    return `${t('system.account.connectedAt', { when: formatWhen(account.connectedAt) })}, ${used}`;
}

let stopEvents: (() => void) | null = null;
onMounted(async () => {
    // Connected, disconnected, refused by Google, or a sign-in started or ended anywhere: read again.
    stopEvents = onScreenEvent('account', () => void load());
    await load();
});
onBeforeUnmount(() => stopEvents?.());
</script>

<template>
    <PageHeader :title="t('menu.item.account')" :icon="ICONS.account">
        <button v-if="view?.providers.google" type="button" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="busy" @click="connect()">
            <i class="fa-brands fa-google me-1" aria-hidden="true"></i>{{ t('system.account.connect') }}
        </button>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('system.account.intro') }}</p>
    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <div v-if="notice" class="alert theme-info" role="status">{{ notice }}</div>
    <p v-if="!view && !error" class="fg-2">{{ t('system.account.loading') }}</p>

    <template v-if="view">
        <!-- Without accounts.google: how to set it up. -->
        <div v-if="!view.providers.google" class="card mb-3">
            <div class="card-body">
                <h2 class="h6">{{ t('system.account.setupTitle') }}</h2>
                <p class="text-sm">{{ t('system.account.setupLead') }}</p>
                <ol class="text-sm">
                    <li>{{ t('system.account.setup1') }}</li>
                    <li>{{ t('system.account.setup2') }}</li>
                    <li>{{ t('system.account.setup3') }}</li>
                    <li>{{ t('system.account.setup4') }}</li>
                    <li>
                        {{ t('system.account.setup5') }}
                        <pre class="text-xs mt-1 mb-0">{{ SETUP_CONFIG }}</pre>
                    </li>
                </ol>
            </div>
        </div>
        <p v-else class="fg-2 text-sm">{{ asksLine(view.scopes) }}</p>

        <!-- A sign-in waiting: where its page is, and the box for an address from another device. -->
        <div v-if="view.signIn" class="card mb-3">
            <div class="card-body d-grid gap-2">
                <div class="d-flex flex-wrap align-items-center gap-2">
                    <i class="fa-solid fa-hourglass-half" aria-hidden="true"></i>
                    <span>{{ openedIn === 'browser' ? t('system.account.waitingOpened') : openedIn === 'tab' ? t('system.account.waitingTab') : t('system.account.waiting') }}</span>
                    <a :href="view.signIn.url" target="_blank" rel="noopener noreferrer" class="btn-outline theme-secondary btn-sm ms-auto">{{ t('system.account.openPage') }}</a>
                    <button type="button" class="btn-outline theme-secondary btn-sm" @click="copyPage">{{ t('system.account.copyPage') }}</button>
                    <button type="button" class="btn-outline theme-danger btn-sm" :disabled="busy" @click="cancel">{{ t('system.account.cancel') }}</button>
                </div>
                <form class="d-grid gap-1" @submit.prevent="finish">
                    <label for="account-address" class="text-sm fg-2">{{ t('system.account.pasteLabel') }}</label>
                    <div class="input-group">
                        <input id="account-address" v-model="address" type="url" class="form-control" autocomplete="off" :placeholder="t('system.account.pastePlaceholder')" />
                        <button type="submit" class="btn-solid theme-primary" :disabled="busy || !address.trim()">{{ t('system.account.pasteSubmit') }}</button>
                    </div>
                </form>
            </div>
        </div>

        <p v-if="view.accounts.length === 0" class="fg-2">{{ t('system.account.empty') }}</p>
        <ul v-else class="list-group" :aria-label="t('menu.item.account')">
            <li v-for="account in view.accounts" :key="account.id" class="list-group-item d-flex flex-wrap align-items-start gap-3">
                <i class="fa-brands fa-google mt-1" aria-hidden="true"></i>
                <div class="flex-grow-1 min-w-0 d-grid gap-1">
                    <span class="fw-semibold">{{ account.email }}</span>
                    <span class="text-sm">{{ scopesLine(account.scopes) }}</span>
                    <span class="text-xs fg-2">{{ usedBy(account) }} · {{ when(account) }}</span>
                    <span v-if="account.error" class="text-sm fg-danger"><i class="fa-solid fa-triangle-exclamation me-1" aria-hidden="true"></i>{{ t('system.account.errorInvalidGrant') }}</span>
                </div>
                <div class="d-flex gap-2">
                    <button v-if="view.providers.google" type="button" class="btn-outline theme-secondary btn-sm" :disabled="busy" @click="connect(account)">
                        {{ t('system.account.connectAgain') }}
                    </button>
                    <button type="button" class="btn-outline theme-danger btn-sm" :disabled="busy" @click="disconnect(account)">{{ t('system.account.disconnect') }}</button>
                </div>
            </li>
        </ul>
    </template>
</template>
