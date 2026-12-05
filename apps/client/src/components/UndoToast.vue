<script setup lang="ts">
import { RouterLink } from 'vue-router';
import { t } from '../i18n/index.ts';
import { undoToast } from '../undo-toast.ts';
import { changeText, undoKind } from '../pages/system/common/change.ts';

/** The Undo toast (docs/undo.md, After a change on a screen): what a change on a screen did, with Undo (or Redo), for a few seconds. */
const toast = undoToast;
const state = toast.state;
</script>

<template>
    <div
        v-if="state.change"
        class="undo-toast"
        role="status"
        aria-live="polite"
        @mouseenter="toast.hold(true)"
        @mouseleave="toast.hold(false)"
        @focusin="toast.hold(true)"
        @focusout="toast.hold(false)"
    >
        <div class="d-flex align-items-center gap-2">
            <span class="flex-grow-1 min-w-0 text-sm text-break">{{ changeText(state.change) }}</span>
            <button v-if="state.change.undoable" type="button" class="btn-solid theme-primary btn-sm text-nowrap" :disabled="state.busy" @click="toast.undo()">
                <i class="fa-solid me-1" :class="undoKind(state.change) === 'redo' ? 'fa-rotate-right' : 'fa-rotate-left'" aria-hidden="true"></i
                >{{ undoKind(state.change) === 'redo' ? t('undo.toast.redo') : t('undo.toast.undo') }}
            </button>
            <RouterLink :to="{ name: 'system-change', query: { change: String(state.change.id) } }" class="btn-text btn-sm text-nowrap" @click="toast.close()">{{
                t('undo.toast.history')
            }}</RouterLink>
            <button type="button" class="btn-close" :aria-label="t('undo.toast.close')" @click="toast.close()"></button>
        </div>
        <div v-if="state.error" class="d-flex flex-wrap align-items-center gap-2 mt-2">
            <span class="text-sm fg-danger me-auto">{{ state.error }}</span>
            <button v-if="state.later" type="button" class="btn-outline theme-secondary btn-sm text-nowrap" :disabled="state.busy" @click="toast.undo(true)">{{ t('undo.toast.undoBoth') }}</button>
        </div>
    </div>
</template>

<style scoped>
.undo-toast {
    position: fixed;
    left: 50%;
    bottom: 1rem;
    transform: translateX(-50%);
    z-index: var(--bs-z-toast, 1090);
    width: min(32rem, calc(100vw - 2rem));
    padding: 0.5rem 0.75rem;
    border: 1px solid var(--bs-border-color);
    border-radius: 0.75rem;
    background: var(--bs-bg-1);
    color: var(--bs-fg-1);
    box-shadow: var(--bs-box-shadow-lg);
}
</style>
