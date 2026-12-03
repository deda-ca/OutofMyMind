<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { VaultAccountView, VaultImported, VaultUse, VaultView } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { onScreenEvent } from '../../alerts.ts';
import { has, t } from '../../i18n/index.ts';
import { useScreen } from '../../screen.ts';
import { formatWhen } from './common/maintenance.ts';
import { checkLine, usedLine, usesLine, vaultScreen } from './common/vault.ts';
import VaultAccountForm from './VaultAccountForm.vue';

/**
 * System → Vault (docs/vault.md): locked, the passphrase box; unlocked, Lock now, the passphrase (set, change, remove,
 * reset), and the Accounts: each one's page (VaultAccountForm), Add account, Import from the config file, the config
 * entries now ignored, and the deleted ones with Restore. A Google sign-in waiting shows with its paste box.
 */
const view = ref<VaultView | null>(null);
const error = ref('');
const notice = ref('');
const busy = ref(false);
/** The account open: an id, `new`, or none (the list). */
const editing = ref<string | null>(null);
const tab = ref<'accounts' | 'passphrase'>('accounts');
const unlockWith = ref('');
const passphrase = ref({ current: '', next: '', again: '', confirm: '' });
const imported = ref<VaultImported[]>([]);
const openedIn = ref<'browser' | 'tab' | null>(null);
const address = ref('');

useScreen(() => (view.value ? vaultScreen(view.value) : null));

const lockedOut = computed(() => {
    const until = view.value?.state.lockedOutUntil;
    return until && new Date(until).getTime() > Date.now() ? until : null;
});
const lockAfterLine = computed(() => {
    const ms = view.value?.state.lockAfter;
    return ms ? t('system.vault.lockAfter', { after: `${Math.round(ms / 60000)} min` }) : '';
});

async function load(): Promise<void> {
    try {
        view.value = await api.vault.get();
        if (!view.value.signIn) openedIn.value = null;
        error.value = '';
    } catch (e) {
        error.value = errorMessage(e);
    }
}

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

function unlock(): Promise<void> {
    return run(async () => {
        await api.vault.unlock(unlockWith.value);
        unlockWith.value = '';
    });
}

function lock(): Promise<void> {
    editing.value = null;
    return run(async () => void (await api.vault.lock()));
}

function clearPassphrase(): void {
    passphrase.value = { current: '', next: '', again: '', confirm: '' };
}

function setPassphrase(): Promise<void> {
    const { current, next, again } = passphrase.value;
    if (next !== again) {
        error.value = t('system.vault.passphraseMismatch');
        return Promise.resolve();
    }
    return run(async () => {
        await api.vault.setPassphrase(next, view.value?.state.passphrase ? current : undefined);
        clearPassphrase();
        notice.value = t('system.vault.passphraseSet');
    });
}

function removePassphrase(): Promise<void> {
    return run(async () => {
        await api.vault.removePassphrase(passphrase.value.current);
        clearPassphrase();
        notice.value = t('system.vault.passphraseRemoved');
    });
}

function reset(): Promise<void> {
    if (passphrase.value.confirm !== 'reset') return Promise.resolve();
    return run(async () => {
        const { deleted } = await api.vault.reset();
        clearPassphrase();
        editing.value = null;
        notice.value = t('system.vault.resetDone', { count: deleted });
    });
}

function importAll(force = false): Promise<void> {
    return run(async () => {
        imported.value = (await api.vault.import(force ? { force, emails: imported.value.filter((item) => !item.id).map((item) => item.email) } : {})).imported;
    });
}

function importLine(item: VaultImported): string {
    if (item.id) return t('system.vault.imported', { email: item.email });
    const why =
        item.tried && !item.tried.ok
            ? item.tried.checks
                  .filter((check) => !check.ok)
                  .map(checkLine)
                  .join('; ')
            : item.error && has(item.error)
              ? t(item.error)
              : (item.error ?? '');
    return t('system.vault.importFailed', { email: item.email, error: why });
}

function restore(account: VaultAccountView): Promise<void> {
    return run(async () => void (await api.vault.restore(account.id)));
}

/** Starts Sign in with Google for an account (or a new one): Jarvis's browser opens Google's page, or a new tab here does. */
function google(account: string | null, uses: VaultUse[]): Promise<void> {
    return run(async () => {
        const started = await api.vault.startGoogle({ ...(account ? { account } : {}), uses });
        address.value = '';
        if (started.opened) openedIn.value = 'browser';
        else {
            window.open(started.url, '_blank', 'noopener');
            openedIn.value = 'tab';
        }
    });
}

function finishGoogle(): Promise<void> {
    const signIn = view.value?.signIn;
    if (!signIn || !address.value.trim()) return Promise.resolve();
    return run(async () => {
        await api.vault.finishGoogle(signIn.id, address.value.trim());
        address.value = '';
        notice.value = t('system.vault.saved');
    });
}

function cancelGoogle(): Promise<void> {
    const signIn = view.value?.signIn;
    return signIn ? run(async () => void (await api.vault.cancelGoogle(signIn.id))) : Promise.resolve();
}

let stopEvents: (() => void) | null = null;
onMounted(async () => {
    // Locked or unlocked, an account changed, a sign-in started or ended, anywhere: read again.
    stopEvents = onScreenEvent('vault', () => void load());
    await load();
});
onBeforeUnmount(() => stopEvents?.());
</script>

<template>
    <PageHeader :title="t('menu.item.vault')" :icon="ICONS.vault">
        <button v-if="view && !view.state.locked && view.state.passphrase" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="busy" @click="lock">
            <i class="fa-solid fa-lock me-1" aria-hidden="true"></i>{{ t('system.vault.lockNow') }}
        </button>
    </PageHeader>

    <p class="fg-2 text-sm mb-3">{{ t('system.vault.intro') }}</p>
    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <div v-if="notice" class="alert theme-info" role="status">{{ notice }}</div>
    <p v-if="!view && !error" class="fg-2">{{ t('system.vault.loading') }}</p>

    <!-- Locked: the passphrase. -->
    <div v-if="view?.state.locked" class="card">
        <form class="card-body d-grid gap-2" @submit.prevent="unlock">
            <h2 class="h6 mb-0"><i class="fa-solid fa-lock me-1" aria-hidden="true"></i>{{ t('system.vault.lockedTitle') }}</h2>
            <p class="text-sm fg-2 mb-0">{{ t('system.vault.lockedLead') }}</p>
            <label for="vault-unlock" class="form-label mb-0">{{ t('system.vault.passphrase') }}</label>
            <div class="input-group">
                <input id="vault-unlock" v-model="unlockWith" type="password" class="form-control" autocomplete="current-password" required />
                <button type="submit" class="btn-solid theme-primary" :disabled="busy || !unlockWith || lockedOut !== null">{{ t('system.vault.unlock') }}</button>
            </div>
            <p v-if="lockedOut" class="text-sm fg-danger mb-0">{{ t('system.vault.lockedOut', { when: formatWhen(lockedOut) }) }}</p>
        </form>
    </div>

    <template v-else-if="view">
        <!-- A Google sign-in waiting: where its page is, and the box for an address from another device. -->
        <div v-if="view.signIn" class="card mb-3">
            <div class="card-body d-grid gap-2">
                <div class="d-flex flex-wrap align-items-center gap-2">
                    <i class="fa-solid fa-hourglass-half" aria-hidden="true"></i>
                    <span>{{ openedIn === 'browser' ? t('system.vault.googleWaitingOpened') : openedIn === 'tab' ? t('system.vault.googleWaitingTab') : t('system.vault.googleWaiting') }}</span>
                    <a :href="view.signIn.url" target="_blank" rel="noopener noreferrer" class="btn-outline theme-secondary btn-sm ms-auto">{{ t('system.vault.openPage') }}</a>
                    <button type="button" class="btn-outline theme-danger btn-sm" :disabled="busy" @click="cancelGoogle">{{ t('system.vault.cancel') }}</button>
                </div>
                <form class="d-grid gap-1" @submit.prevent="finishGoogle">
                    <label for="vault-address" class="text-sm fg-2">{{ t('system.vault.pasteLabel') }}</label>
                    <div class="input-group">
                        <input id="vault-address" v-model="address" type="url" class="form-control" autocomplete="off" :placeholder="t('system.vault.pastePlaceholder')" />
                        <button type="submit" class="btn-solid theme-primary" :disabled="busy || !address.trim()">{{ t('system.vault.pasteSubmit') }}</button>
                    </div>
                </form>
            </div>
        </div>

        <ul class="nav nav-tabs mb-3">
            <li class="nav-item">
                <button type="button" :class="['nav-link', { active: tab === 'accounts' }]" @click="tab = 'accounts'">{{ t('system.vault.accounts') }}</button>
            </li>
            <li class="nav-item">
                <button type="button" :class="['nav-link', { active: tab === 'passphrase' }]" @click="tab = 'passphrase'">{{ t('system.vault.security') }}</button>
            </li>
        </ul>

        <!-- The passphrase: set, change, remove; and reset, for a forgotten one. -->
        <div v-if="tab === 'passphrase'" class="d-grid gap-3">
            <p class="text-sm mb-0">{{ view.state.passphrase ? t('system.vault.hasPassphraseLead') : t('system.vault.noPassphraseLead') }}</p>
            <p v-if="lockAfterLine" class="text-sm fg-2 mb-0">{{ lockAfterLine }}</p>
            <form class="card" @submit.prevent="setPassphrase">
                <div class="card-body d-grid gap-2">
                    <h2 class="h6 mb-0">{{ view.state.passphrase ? t('system.vault.changePassphrase') : t('system.vault.setPassphrase') }}</h2>
                    <p class="text-sm fg-danger mb-0">{{ t('system.vault.passphraseWarning') }}</p>
                    <template v-if="view.state.passphrase">
                        <label for="vault-current" class="form-label mb-0">{{ t('system.vault.currentPassphrase') }}</label>
                        <input id="vault-current" v-model="passphrase.current" type="password" class="form-control" autocomplete="current-password" />
                    </template>
                    <label for="vault-next" class="form-label mb-0">{{ t('system.vault.newPassphrase') }}</label>
                    <input id="vault-next" v-model="passphrase.next" type="password" class="form-control" autocomplete="new-password" minlength="12" />
                    <label for="vault-again" class="form-label mb-0">{{ t('system.vault.repeatPassphrase') }}</label>
                    <input id="vault-again" v-model="passphrase.again" type="password" class="form-control" autocomplete="new-password" />
                    <div class="d-flex flex-wrap gap-2">
                        <button type="submit" class="btn-solid theme-primary" :disabled="busy || !passphrase.next">{{ t('system.vault.save') }}</button>
                        <button v-if="view.state.passphrase" type="button" class="btn-outline theme-danger" :disabled="busy || !passphrase.current" @click="removePassphrase">
                            {{ t('system.vault.removePassphrase') }}
                        </button>
                    </div>
                </div>
            </form>
            <form class="card" @submit.prevent="reset">
                <div class="card-body d-grid gap-2">
                    <h2 class="h6 mb-0">{{ t('system.vault.reset') }}</h2>
                    <p class="text-sm mb-0">{{ t('system.vault.resetLead') }}</p>
                    <div class="input-group">
                        <input
                            v-model="passphrase.confirm"
                            type="text"
                            class="form-control"
                            autocomplete="off"
                            :aria-label="t('system.vault.resetConfirm')"
                            :placeholder="t('system.vault.resetConfirm')"
                        />
                        <button type="submit" class="btn-solid theme-danger" :disabled="busy || passphrase.confirm !== 'reset'">{{ t('system.vault.reset') }}</button>
                    </div>
                </div>
            </form>
        </div>

        <VaultAccountForm
            v-else-if="editing"
            :key="editing"
            :id="editing === 'new' ? null : editing"
            :google="view.google"
            :busy="busy"
            @back="
                editing = null;
                load();
            "
            @saved="(id) => (editing = id)"
            @google="google"
        />

        <!-- The accounts. -->
        <div v-else class="d-grid gap-3">
            <div class="d-flex flex-wrap gap-2">
                <button type="button" class="btn-solid theme-primary btn-sm" :disabled="busy" @click="editing = 'new'">
                    <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('system.vault.add') }}
                </button>
            </div>

            <div v-if="view.ignored.length" class="alert theme-warning d-grid gap-1" role="status">
                <span class="fw-semibold">{{ t('system.vault.ignoredTitle') }}</span>
                <span class="text-sm">{{ t('system.vault.ignoredLead') }}</span>
                <ul class="mb-0 text-sm">
                    <li v-for="line in view.ignored" :key="line">
                        <code>{{ line }}</code>
                    </li>
                </ul>
            </div>

            <div v-if="view.importable.length || imported.length" class="card">
                <div class="card-body d-grid gap-2">
                    <h2 class="h6 mb-0">{{ t('system.vault.importTitle') }}</h2>
                    <p class="text-sm mb-0">{{ t('system.vault.importLead') }}</p>
                    <ul v-if="view.importable.length" class="mb-0 text-sm">
                        <li v-for="candidate in view.importable" :key="candidate.email">{{ candidate.email }}: {{ usesLine(candidate.uses) }} ({{ candidate.from.join(', ') }})</li>
                    </ul>
                    <ul v-if="imported.length" class="mb-0 text-sm">
                        <li v-for="item in imported" :key="item.email" :class="item.id ? 'fg-success' : 'fg-danger'">{{ importLine(item) }}</li>
                    </ul>
                    <div class="d-flex flex-wrap gap-2">
                        <button v-if="view.importable.length" type="button" class="btn-solid theme-primary btn-sm" :disabled="busy" @click="importAll()">{{ t('system.vault.importButton') }}</button>
                        <button v-if="imported.some((item) => !item.id && item.tried)" type="button" class="btn-outline theme-warning btn-sm" :disabled="busy" @click="importAll(true)">
                            {{ t('system.vault.importAnyway') }}
                        </button>
                    </div>
                </div>
            </div>

            <p v-if="view.accounts.length === 0" class="fg-2 mb-0">{{ t('system.vault.empty') }}</p>
            <ul v-else class="list-group" :aria-label="t('system.vault.accounts')">
                <li v-for="account in view.accounts" :key="account.id" class="list-group-item">
                    <button type="button" class="btn-text w-100 text-start d-flex flex-wrap align-items-start gap-3 p-0" @click="editing = account.id">
                        <i :class="[account.signIn === 'google' ? 'fa-brands fa-google' : 'fa-solid fa-key', 'mt-1']" aria-hidden="true"></i>
                        <span class="flex-grow-1 min-w-0 d-grid gap-1">
                            <span class="fw-semibold"
                                >{{ account.name }} <span class="fg-2 fw-normal">&lt;{{ account.email }}&gt;</span></span
                            >
                            <span class="text-sm">{{ usesLine(account.uses) }}</span>
                            <span class="text-xs fg-2">{{ account.signIn === 'google' ? t('system.vault.signInGoogle') : t('system.vault.signInPassword') }} · {{ usedLine(account) }}</span>
                            <span v-if="account.needsReconnect" class="text-sm fg-danger"
                                ><i class="fa-solid fa-triangle-exclamation me-1" aria-hidden="true"></i>{{ t('system.vault.needsReconnect') }}</span
                            >
                        </span>
                    </button>
                </li>
            </ul>

            <section v-if="view.deleted.length" class="d-grid gap-2">
                <h2 class="h6 mb-0">{{ t('system.vault.deleted') }}</h2>
                <ul class="list-group">
                    <li v-for="account in view.deleted" :key="account.id" class="list-group-item d-flex align-items-center gap-2">
                        <span class="flex-grow-1 text-sm">{{ account.name }} &lt;{{ account.email }}&gt; · {{ t('system.vault.deletedAt', { when: formatWhen(account.deletedAt) }) }}</span>
                        <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="busy" @click="restore(account)">{{ t('system.vault.restore') }}</button>
                    </li>
                </ul>
            </section>
        </div>
    </template>
</template>
