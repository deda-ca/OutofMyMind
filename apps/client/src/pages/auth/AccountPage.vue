<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import PageHeader from '../../components/PageHeader.vue';
import { user } from '../../auth.ts';
import { t } from '../../i18n/index.ts';

/** The shortest new password the form accepts: the server's default. A longer `auth.password.minLength` is enforced by the server. */
const MIN_LENGTH = 8;

const form = reactive({ currentPassword: '', newPassword: '', confirm: '' });
const loading = ref(false);
const error = ref('');
const done = ref(false);

const mismatch = computed(() => form.confirm !== '' && form.confirm !== form.newPassword);

async function onSubmit() {
    done.value = false;
    if (form.newPassword !== form.confirm) {
        error.value = t('auth.account.mismatch');
        return;
    }
    error.value = '';
    loading.value = true;
    try {
        await api.auth.changePassword({ currentPassword: form.currentPassword, newPassword: form.newPassword });
        form.currentPassword = form.newPassword = form.confirm = '';
        done.value = true;
    } catch (err) {
        error.value = errorMessage(err);
    } finally {
        loading.value = false;
    }
}
</script>

<template>
    <PageHeader :title="t('auth.account.title')" icon="fa-solid fa-user" />
    <p class="fg-2">{{ t('auth.account.lead') }}</p>
    <p v-if="user" class="fw-semibold">
        {{ user.firstName }} {{ user.lastName }} <span class="fg-2 fw-normal">· {{ user.email }}</span>
    </p>

    <div style="max-width: 24rem">
        <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>
        <div v-if="done" class="alert theme-success" role="status">{{ t('auth.account.changed') }}</div>

        <form class="d-grid gap-3" novalidate @submit.prevent="onSubmit">
            <div class="form-group">
                <label class="form-label" for="currentPassword">{{ t('auth.account.currentPassword') }}</label>
                <input id="currentPassword" v-model="form.currentPassword" type="password" class="form-control" autocomplete="current-password" required maxlength="64" />
            </div>
            <div class="form-group">
                <label class="form-label" for="newPassword">{{ t('auth.account.newPassword') }}</label>
                <input id="newPassword" v-model="form.newPassword" type="password" class="form-control" autocomplete="new-password" required :minlength="MIN_LENGTH" maxlength="64" />
            </div>
            <div class="form-group">
                <label class="form-label" for="confirm">{{ t('auth.account.confirmPassword') }}</label>
                <input id="confirm" v-model="form.confirm" type="password" class="form-control" autocomplete="new-password" required maxlength="64" :aria-invalid="mismatch" />
                <div v-if="mismatch" class="text-sm fg-danger">{{ t('auth.account.mismatch') }}</div>
            </div>
            <button type="submit" class="btn-solid theme-primary" :disabled="loading || mismatch">
                <span v-if="loading" class="spinner-border spinner-sm me-2" role="status" aria-hidden="true"></span>
                {{ t('auth.account.submit') }}
            </button>
        </form>
    </div>
</template>
