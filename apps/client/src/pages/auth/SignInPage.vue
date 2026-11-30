<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../api/errors.ts';
import { safeRedirect } from '../../auth.ts';
import { t } from '../../i18n/index.ts';

const route = useRoute();
const router = useRouter();

const form = reactive({ email: '', password: '', rememberMe: false });
const loading = ref(false);
const error = ref('');

async function onSubmit() {
    error.value = '';
    loading.value = true;
    try {
        await api.auth.signIn(form.email, form.password, form.rememberMe);
        await router.push(safeRedirect(route.query.redirect));
    } catch (err) {
        error.value = errorMessage(err);
    } finally {
        loading.value = false;
    }
}
</script>

<template>
    <div class="d-flex justify-content-center py-5 px-3 overflow-auto">
        <div style="width: 100%; max-width: 24rem">
            <div class="text-center mb-4">
                <i class="fa-solid fa-right-to-bracket fa-2x mb-2 fg-primary" aria-hidden="true"></i>
                <h1 class="h3 fw-bold">{{ t('auth.signIn.title') }}</h1>
                <p class="fg-2 mb-0">{{ t('auth.signIn.welcome') }}</p>
            </div>

            <div v-if="error" class="alert theme-danger" role="alert">{{ error }}</div>

            <form class="d-grid gap-3" novalidate @submit.prevent="onSubmit">
                <div class="form-group">
                    <label class="form-label" for="email"><i class="fa-solid fa-envelope me-2" aria-hidden="true"></i>{{ t('auth.field.email') }}</label>
                    <input id="email" v-model.trim="form.email" type="email" class="form-control" autocomplete="username" required />
                </div>
                <div class="form-group">
                    <label class="form-label" for="password"><i class="fa-solid fa-lock me-2" aria-hidden="true"></i>{{ t('auth.field.password') }}</label>
                    <input id="password" v-model="form.password" type="password" class="form-control" autocomplete="current-password" required maxlength="64" />
                </div>
                <div class="d-flex align-items-center gap-2">
                    <input id="rememberMe" v-model="form.rememberMe" type="checkbox" class="check" />
                    <label for="rememberMe">{{ t('auth.field.remember') }}</label>
                </div>
                <button type="submit" class="btn-solid theme-primary" :disabled="loading">
                    <span v-if="loading" class="spinner-border spinner-sm me-2" role="status" aria-hidden="true"></span>
                    {{ t('auth.signIn.submit') }}
                </button>
            </form>
        </div>
    </div>
</template>
