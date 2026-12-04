<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { Device, PairingCode } from '@jarvis/api';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { onScreenEvent } from '../../alerts.ts';
import PageHeader from '../../components/PageHeader.vue';
import { ICONS } from '../../icons.ts';
import { t } from '../../i18n/index.ts';
import { expired, qrImage, timeLeft } from './common/device.ts';

/**
 * AI → Devices (docs/devices.md): the paired phones (name, kind, online, last seen, app version), rename and Remove; and
 * Add an Android phone: two QR codes, the app's download and the pairing link, with the code and its time left. It
 * reloads when a device is paired, renamed, removed, or goes online or offline (the event stream's `device`).
 */
const devices = ref<Device[] | null>(null);
const error = ref('');
const notice = ref('');

async function load(): Promise<void> {
    try {
        const before = new Set(devices.value?.map((device) => device._id) ?? []);
        devices.value = (await api.device.list()).devices;
        error.value = '';
        // A phone paired while its code is shown: the code is used up, so it goes.
        const added = pairing.value ? devices.value.find((device) => !before.has(device._id)) : undefined;
        if (added) {
            notice.value = t('ai.device.paired', { name: added.name });
            closePairing();
        }
    } catch (caught) {
        error.value = errorMessage(caught);
    }
}

let stopEvents: (() => void) | null = null;
onMounted(() => {
    void load();
    stopEvents = onScreenEvent('device', () => void load());
});
onUnmounted(() => {
    stopEvents?.();
    stopClock();
});

/** Runs a change, then loads the list again; a failure shows above. */
async function change(task: () => Promise<unknown>, done = ''): Promise<void> {
    try {
        await task();
        notice.value = done;
    } catch (caught) {
        error.value = errorMessage(caught);
    }
    await load();
}

function rename(device: Device): void {
    const name = window.prompt(t('ai.device.renamePrompt'), device.name);
    if (name === null || name.trim() === '' || name.trim() === device.name) return;
    void change(() => api.device.rename(device._id, name.trim()));
}

function remove(device: Device): void {
    if (!window.confirm(t('ai.device.removeConfirm', { name: device.name }))) return;
    void change(() => api.device.remove(device._id), t('ai.device.removed', { name: device.name }));
}

const kindLabel = (device: Device) => (device.kind === 'android' ? t('ai.device.android') : t('ai.device.satellite'));
const when = (at: string) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// Add an Android phone: a code, its two QR codes, and the time left, counted down each second.
const pairing = ref<PairingCode | null>(null);
const making = ref(false);
const images = ref<{ app: string; link: string } | null>(null);
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | null = null;

function stopClock(): void {
    if (clock) clearInterval(clock);
    clock = null;
}

async function newCode(): Promise<void> {
    making.value = true;
    notice.value = '';
    try {
        const code = await api.device.code();
        images.value = { app: await qrImage(code.appUrl), link: await qrImage(code.link) };
        pairing.value = code;
        error.value = '';
        now.value = Date.now();
        stopClock();
        clock = setInterval(() => {
            now.value = Date.now();
            if (pairing.value && expired(pairing.value.expireAt, now.value)) stopClock();
        }, 1000);
    } catch (caught) {
        error.value = errorMessage(caught);
    } finally {
        making.value = false;
    }
}

function closePairing(): void {
    pairing.value = null;
    images.value = null;
    stopClock();
}

const codeExpired = computed(() => (pairing.value ? expired(pairing.value.expireAt, now.value) : false));
const left = computed(() => (pairing.value ? timeLeft(pairing.value.expireAt, now.value) : ''));
</script>

<template>
    <PageHeader :title="t('menu.item.device')" :icon="ICONS.device">
        <button v-if="!pairing" type="button" class="btn-solid theme-primary btn-sm" :disabled="making" @click="newCode">
            <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('ai.device.add') }}
        </button>
    </PageHeader>

    <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
    <div v-if="notice" class="alert theme-success" role="status">{{ notice }}</div>

    <section v-if="pairing && images" class="card mb-3" aria-labelledby="device-add">
        <div class="card-header flex-row align-items-center justify-content-between gap-2">
            <h2 id="device-add" class="text-md fw-semibold mb-0">{{ t('ai.device.addTitle') }}</h2>
            <button type="button" class="btn-text btn-sm" @click="closePairing">{{ t('ai.device.close') }}</button>
        </div>
        <div class="card-body">
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div class="text-center">
                    <h3 class="text-md fw-semibold">{{ t('ai.device.downloadTitle') }}</h3>
                    <img :src="images.app" :alt="t('ai.device.qrAlt', { text: pairing.appUrl })" class="device-qr img-fluid mb-2" />
                    <p class="text-sm fg-2 mb-1">{{ t('ai.device.downloadHint') }}</p>
                    <p class="text-xs fg-3 text-break mb-0">{{ pairing.appUrl }}</p>
                </div>
                <div class="text-center" :class="{ 'opacity-50': codeExpired }">
                    <h3 class="text-md fw-semibold">{{ t('ai.device.pairTitle') }}</h3>
                    <img :src="images.link" :alt="t('ai.device.qrAlt', { text: pairing.link })" class="device-qr img-fluid mb-2" />
                    <p class="text-sm fg-2 mb-1">{{ t('ai.device.pairHint') }}</p>
                    <p class="text-lg fw-semibold font-monospace mb-0">{{ t('ai.device.code', { code: pairing.code }) }}</p>
                </div>
            </div>
            <div class="d-flex flex-wrap align-items-center justify-content-center gap-2 mt-3">
                <span class="text-sm" :class="codeExpired ? 'fg-danger' : 'fg-2'" role="status">{{ codeExpired ? t('ai.device.expired') : t('ai.device.timeLeft', { time: left }) }}</span>
                <button type="button" class="btn-outline theme-secondary btn-sm" :disabled="making" @click="newCode">
                    <i class="fa-solid fa-rotate me-1" aria-hidden="true"></i>{{ making ? t('ai.device.makingCode') : t('ai.device.newCode') }}
                </button>
            </div>
        </div>
    </section>

    <p class="fg-2 text-sm">{{ t('ai.device.hint') }}</p>
    <p v-if="!devices && !error" class="fg-2">{{ t('ai.device.loading') }}</p>
    <p v-else-if="devices && !devices.length" class="fg-2">{{ t('ai.device.none') }}</p>
    <div v-if="devices && devices.length" class="table-responsive">
        <table class="table table-sm table-hover align-middle mb-0">
            <thead>
                <tr>
                    <th scope="col">{{ t('ai.device.name') }}</th>
                    <th scope="col">{{ t('ai.device.kind') }}</th>
                    <th scope="col">{{ t('ai.device.status') }}</th>
                    <th scope="col" class="text-nowrap">{{ t('ai.device.lastSeen') }}</th>
                    <th scope="col">{{ t('ai.device.app') }}</th>
                    <th scope="col" class="text-end">{{ t('ai.device.actions') }}</th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="device in devices" :key="device._id">
                    <td class="fw-semibold">{{ device.name }}</td>
                    <td class="text-sm fg-2">{{ kindLabel(device) }}</td>
                    <td>
                        <span class="badge" :class="device.online ? 'theme-success' : 'theme-secondary'">{{ device.online ? t('ai.device.online') : t('ai.device.offline') }}</span>
                    </td>
                    <td class="text-sm fg-2 text-nowrap">{{ device.lastSeenAt ? when(device.lastSeenAt) : t('ai.device.never') }}</td>
                    <td class="text-sm fg-2">{{ device.app ?? t('ai.device.unknownApp') }}</td>
                    <td class="text-end text-nowrap">
                        <div class="d-inline-flex gap-2">
                            <button type="button" class="btn-outline theme-secondary btn-sm" @click="rename(device)">
                                <i class="fa-solid fa-pen me-1" aria-hidden="true"></i>{{ t('ai.device.rename') }}
                            </button>
                            <button type="button" class="btn-outline theme-danger btn-sm" @click="remove(device)">
                                <i class="fa-solid fa-trash me-1" aria-hidden="true"></i>{{ t('ai.device.remove') }}
                            </button>
                        </div>
                    </td>
                </tr>
            </tbody>
        </table>
    </div>
</template>

<style scoped>
/* A QR code big enough to scan from a phone held at arm's length, never wider than its column. */
.device-qr {
    width: 15rem;
    image-rendering: pixelated;
}
</style>
