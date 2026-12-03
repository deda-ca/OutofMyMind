<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { AccountChoice, VaultAccountPage, VaultDiscovery, VaultModuleChoices, VaultTryResult, VaultUse } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { t } from '../../i18n/index.ts';
import { formatWhen } from './common/maintenance.ts';
import { checkLine, domainOf, keyText, emptyForm, formFromAccount, formFromDiscovery, historyLine, inputOf, type AccountForm } from './common/vault.ts';

/**
 * An account of the Vault (docs/vault.md, Adding an account): for a new one, the address first and Find its servers
 * (Thunderbird's list asked only with a yes, sending only the domain); then the servers, what it is for, how it signs in
 * (an app password, a password, or Sign in with Google when it is set up), Try it and Save (or Save anyway). A saved one
 * also shows the modules' choices for it, its earlier versions with Bring this back, and Delete.
 */
const props = defineProps<{ id: string | null; google: boolean; busy: boolean }>();
const emit = defineEmits<{ back: []; saved: [id: string]; google: [account: string | null, uses: VaultUse[]] }>();

const form = ref<AccountForm>(emptyForm());
const page = ref<VaultAccountPage | null>(null);
const found = ref<VaultDiscovery | null>(null);
const tried = ref<VaultTryResult | null>(null);
const error = ref('');
const notice = ref('');
const working = ref(false);
const disabled = computed(() => working.value || props.busy);

/** A new account shows the rest of the form once its servers were looked for. */
const showServers = computed(() => props.id !== null || found.value !== null);
const uses = computed<VaultUse[]>(() => inputOf(form.value).uses);

async function load(): Promise<void> {
    if (!props.id) return;
    try {
        page.value = await api.vault.account(props.id);
        form.value = formFromAccount(page.value.account);
    } catch (e) {
        error.value = errorMessage(e);
    }
}

async function run(action: () => Promise<void>): Promise<void> {
    working.value = true;
    error.value = '';
    notice.value = '';
    try {
        await action();
    } catch (e) {
        error.value = errorMessage(e);
    } finally {
        working.value = false;
    }
}

function find(ispdb = false): Promise<void> {
    return run(async () => {
        const discovery = await api.vault.discover(form.value.email.trim(), ispdb);
        found.value = discovery;
        form.value = formFromDiscovery(form.value, discovery);
        tried.value = null;
    });
}

function tryIt(): Promise<void> {
    return run(async () => {
        tried.value = await api.vault.try({ ...inputOf(form.value), ...(props.id ? { id: props.id } : {}) });
    });
}

function save(force = false): Promise<void> {
    return run(async () => {
        const input = { ...inputOf(form.value), force };
        const saved = props.id ? await api.vault.change(props.id, input) : await api.vault.add(input);
        tried.value = saved.tried;
        if (!saved.id) {
            error.value = t('api.vault.tryFailed');
            return;
        }
        form.value.password = '';
        notice.value = t('system.vault.saved');
        emit('saved', saved.id);
        if (props.id) await load();
    });
}

function choose(module: VaultModuleChoices, choice: AccountChoice, value: boolean | string[]): Promise<void> {
    if (!props.id) return Promise.resolve();
    const id = props.id;
    return run(async () => {
        await api.vault.choose(id, module.module.id, { [choice.key]: value });
        await load();
    });
}

function toggle(module: VaultModuleChoices, choice: AccountChoice & { kind: 'set' }, option: string): Promise<void> {
    const value = choice.value.includes(option) ? choice.value.filter((item) => item !== option) : [...choice.value, option];
    return choose(module, choice, value);
}

function restoreVersion(version: number): Promise<void> {
    const account = page.value?.account;
    if (!account || !window.confirm(t('system.vault.restoreConfirm', { name: account.name }))) return Promise.resolve();
    return run(async () => {
        await api.vault.restore(account.id, version);
        await load();
    });
}

function remove(): Promise<void> {
    const account = page.value?.account;
    if (!account || !window.confirm(t('system.vault.deleteConfirm', { name: account.name }))) return Promise.resolve();
    return run(async () => {
        await api.vault.delete(account.id);
        emit('back');
    });
}

// A change elsewhere (a Google sign-in finished, a restore) shows here.
watch(
    () => props.busy,
    (now, before) => {
        if (before && !now) void load();
    }
);
onMounted(load);
defineExpose({ load });
</script>

<template>
    <div class="d-grid gap-3">
        <div>
            <button type="button" class="btn-text btn-sm" @click="emit('back')"><i class="fa-solid fa-arrow-left me-1" aria-hidden="true"></i>{{ t('system.vault.back') }}</button>
        </div>
        <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
        <div v-if="notice" class="alert theme-success" role="status">{{ notice }}</div>

        <!-- The address, and Find its servers (a new account). -->
        <form v-if="!id" class="d-grid gap-2" @submit.prevent="find()">
            <label for="vault-email" class="form-label">{{ t('system.vault.emailLabel') }}</label>
            <div class="input-group">
                <input id="vault-email" v-model="form.email" type="email" class="form-control" autocomplete="off" required />
                <button type="submit" class="btn-solid theme-primary" :disabled="disabled || !form.email.includes('@')">{{ t('system.vault.find') }}</button>
            </div>
            <p v-if="working && !found" class="fg-2 text-sm mb-0">{{ t('system.vault.finding') }}</p>
        </form>

        <template v-if="found">
            <div v-if="found.askIspdb" class="alert theme-info d-grid gap-2" role="status">
                <span>{{ t('system.vault.ispdbAsk', { domain: domainOf(found.email) }) }}</span>
                <div>
                    <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="disabled" @click="find(true)">{{ t('system.vault.ispdbYes') }}</button>
                </div>
            </div>
            <p v-if="found.source === 'none'" class="fg-2 text-sm mb-0">{{ t('system.vault.foundNothing') }}</p>
            <div v-if="found.hostedBy === 'google'" class="alert theme-warning" role="status">{{ google ? t('system.vault.workspace') : t('system.vault.workspaceNoGoogle') }}</div>
            <div v-if="found.hostedBy === 'microsoft' || found.provider === 'outlook'" class="alert theme-warning" role="status">{{ t('system.vault.microsoft') }}</div>
        </template>

        <form v-if="showServers" class="d-grid gap-3" @submit.prevent="save()">
            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                <div>
                    <label for="vault-name" class="form-label">{{ t('system.vault.name') }}</label>
                    <input id="vault-name" v-model="form.name" type="text" class="form-control" required />
                </div>
                <div v-if="id">
                    <label for="vault-email-edit" class="form-label">{{ t('system.vault.emailLabel') }}</label>
                    <input id="vault-email-edit" v-model="form.email" type="email" class="form-control" required />
                </div>
                <div>
                    <label for="vault-from" class="form-label">{{ t('system.vault.fromName') }}</label>
                    <input id="vault-from" v-model="form.fromName" type="text" class="form-control" />
                </div>
                <div>
                    <label for="vault-user" class="form-label">{{ t('system.vault.user') }}</label>
                    <input id="vault-user" v-model="form.user" type="text" class="form-control" autocomplete="off" />
                </div>
            </div>

            <fieldset class="d-grid gap-2">
                <legend class="text-md fw-semibold">{{ t('system.vault.uses') }}</legend>
                <label class="d-flex align-items-center gap-2"><input v-model="form.mail" type="checkbox" class="check" />{{ t('system.vault.usesMail') }}</label>
                <label class="d-flex align-items-center gap-2"><input v-model="form.calendar" type="checkbox" class="check" />{{ t('system.vault.usesCalendar') }}</label>
                <label class="d-flex align-items-center gap-2"><input v-model="form.contacts" type="checkbox" class="check" />{{ t('system.vault.usesContacts') }}</label>
            </fieldset>

            <fieldset v-if="form.mail || form.calendar || form.contacts" class="d-grid gap-2">
                <legend class="text-md fw-semibold">{{ t('system.vault.servers') }}</legend>
                <template v-if="form.mail">
                    <div v-for="kind in ['imap', 'smtp'] as const" :key="kind" class="d-grid gap-1">
                        <span class="text-sm">{{ t(kind === 'imap' ? 'system.vault.imap' : 'system.vault.smtp') }}</span>
                        <div class="d-flex flex-wrap gap-2">
                            <input v-model="form[kind].host" type="text" class="form-control flex-grow-1 w-auto" :aria-label="t('system.vault.host')" :placeholder="t('system.vault.host')" />
                            <input v-model="form[kind].port" type="number" min="1" max="65535" class="form-control w-auto" :aria-label="t('system.vault.port')" :placeholder="t('system.vault.port')" />
                            <select v-model="form[kind].security" class="form-control w-auto" :aria-label="t('system.vault.securityLabel')">
                                <option value="tls">{{ t('system.vault.securityTls') }}</option>
                                <option value="starttls">{{ t('system.vault.securityStarttls') }}</option>
                                <option value="none">{{ t('system.vault.securityNone') }}</option>
                            </select>
                        </div>
                    </div>
                </template>
                <div v-if="form.calendar" class="d-grid gap-1">
                    <label for="vault-caldav" class="text-sm">{{ t('system.vault.caldav') }}</label>
                    <input id="vault-caldav" v-model="form.caldav" type="url" class="form-control" placeholder="https://" />
                </div>
                <div v-if="form.contacts" class="d-grid gap-1">
                    <label for="vault-carddav" class="text-sm">{{ t('system.vault.carddav') }}</label>
                    <input id="vault-carddav" v-model="form.carddav" type="url" class="form-control" placeholder="https://" />
                </div>
            </fieldset>

            <fieldset class="d-grid gap-2">
                <legend class="text-md fw-semibold">{{ t('system.vault.signInTitle') }}</legend>
                <p v-if="page?.account.signIn === 'google'" class="text-sm mb-0">{{ t('system.vault.signInGoogle') }}</p>
                <template v-else>
                    <div v-if="found?.appPasswordUrl" class="text-sm d-grid gap-1">
                        <span
                            >{{ t('system.vault.appPasswordLead') }} <template v-if="found.provider === 'gmail'">{{ t('system.vault.appPasswordGmail') }}</template></span
                        >
                        <span
                            ><a :href="found.appPasswordUrl" target="_blank" rel="noopener noreferrer">{{ t('system.vault.openAppPasswords') }}</a></span
                        >
                    </div>
                    <label for="vault-password" class="form-label mb-0">{{
                        id ? t('system.vault.passwordKeep') : found?.appPasswordUrl ? t('system.vault.appPassword') : t('system.vault.password')
                    }}</label>
                    <input id="vault-password" v-model="form.password" type="password" class="form-control" autocomplete="new-password" />
                </template>
                <div v-if="google && uses.length" class="d-grid gap-1">
                    <span class="text-sm fg-2">{{ t('system.vault.googleLead') }}</span>
                    <div>
                        <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="disabled" @click="emit('google', id, uses)">
                            <i class="fa-brands fa-google me-1" aria-hidden="true"></i>{{ t('system.vault.google') }}
                        </button>
                    </div>
                </div>
            </fieldset>

            <div v-if="tried" :class="['alert', tried.ok ? 'theme-success' : 'theme-danger']" role="status">
                <div class="fw-semibold">{{ tried.ok ? t('system.vault.tryOk') : t('system.vault.tryFailedTitle') }}</div>
                <ul class="mb-0 text-sm">
                    <li v-for="(check, index) in tried.checks" :key="index"><i :class="['fa-solid me-1', check.ok ? 'fa-check' : 'fa-xmark']" aria-hidden="true"></i>{{ checkLine(check) }}</li>
                </ul>
            </div>
            <p v-if="working" class="fg-2 text-sm mb-0">{{ t('system.vault.trying') }}</p>

            <div class="d-flex flex-wrap gap-2">
                <button type="button" class="btn-outline theme-secondary" :disabled="disabled || !uses.length" @click="tryIt">{{ t('system.vault.try') }}</button>
                <button type="submit" class="btn-solid theme-primary" :disabled="disabled || !uses.length">{{ t('system.vault.save') }}</button>
                <button v-if="tried && !tried.ok" type="button" class="btn-outline theme-warning" :disabled="disabled" @click="save(true)">{{ t('system.vault.saveAnyway') }}</button>
                <button v-if="page" type="button" class="btn-outline theme-danger ms-auto" :disabled="disabled" @click="remove">{{ t('system.vault.delete') }}</button>
            </div>
        </form>

        <!-- The modules' choices for this account. -->
        <template v-if="page">
            <section v-for="module in page.choices" :key="module.module.id" class="card">
                <div class="card-body d-grid gap-2">
                    <h3 class="h6 mb-0">{{ t('system.vault.choicesTitle', { icon: module.module.icon, module: module.module.name }) }}</h3>
                    <div v-for="choice in module.choices" :key="choice.key" class="d-grid gap-1">
                        <label v-if="choice.kind === 'bool'" class="d-flex align-items-center gap-2">
                            <span class="switch"><input type="checkbox" role="switch" :checked="choice.value" :disabled="disabled" @change="choose(module, choice, !choice.value)" /></span
                            >{{ keyText(choice.label) }}
                        </label>
                        <template v-else>
                            <span class="text-sm fw-semibold">{{ keyText(choice.label) }}</span>
                            <span v-if="!choice.value.length" class="text-xs fg-2">{{ keyText(choice.noneMeans) }}</span>
                            <label v-for="option in choice.options" :key="option" class="d-flex align-items-center gap-2 text-sm">
                                <input type="checkbox" class="check" :checked="choice.value.includes(option)" :disabled="disabled" @change="toggle(module, choice, option)" />{{ option }}
                            </label>
                        </template>
                    </div>
                </div>
            </section>

            <section v-if="page.account.history.length" class="d-grid gap-2">
                <h3 class="h6 mb-0">{{ t('system.vault.historyTitle') }}</h3>
                <ul class="list-group">
                    <li v-for="entry in [...page.account.history].reverse()" :key="entry.version" class="list-group-item d-flex align-items-center gap-2">
                        <span class="flex-grow-1 text-sm">{{ historyLine(entry) }}</span>
                        <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="disabled" @click="restoreVersion(entry.version)">{{ t('system.vault.restoreVersion') }}</button>
                    </li>
                </ul>
            </section>
            <p class="text-xs fg-2 mb-0">{{ formatWhen(page.account.updatedAt) }}</p>
        </template>
    </div>
</template>
