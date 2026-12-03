<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import SideNav from './SideNav.vue';
import type { SideNavSection } from './side-nav.ts';
import { t } from '../i18n/index.ts';
import { closeNarrowPanel, narrow as panelNarrow, panelShown } from './side-panel.ts';

/**
 * A full-height app section with a side menu on the left and the page on the right. The menu shows its labels, or only
 * its icons (the rail: each link keeps its name as a tooltip and for screen readers). By default the rail is used below
 * the lg breakpoint (992px). The three-bar button switches between the two and remembers the choice in this browser.
 *
 * The menu's top row is the app's only bar: the three-bar button, then the `actions` slot (the theme and the user,
 * given `rail`), pushed to the far right. In the rail they stack.
 */
defineProps<{
    /** The menu's element ID; unique per layout. */
    navId: string;
    /** The menu's name: the panel's label. */
    title: string;
    sections: readonly SideNavSection[];
}>();

/** Shared by every menu in this browser: the app shows one menu at a time. Absent: follow the window width. */
const STORAGE_KEY = 'jarvis.sideNav.mode';
const NARROW = '(max-width: 991.98px)';

function readMode(): 'rail' | 'expanded' | null {
    try {
        const value = window.localStorage.getItem(STORAGE_KEY);
        return value === 'rail' || value === 'expanded' ? value : null;
    } catch {
        return null; // Storage blocked: the menu follows the window width.
    }
}

function writeMode(mode: 'rail' | 'expanded') {
    try {
        window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
        // Storage blocked: the choice lasts until reload.
    }
}

/** The saved choice, or `null` while the window width decides. */
const mode = ref(readMode());
const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null;
// Read during setup, so a narrow window never shows the full menu first.
const narrow = ref(query?.matches ?? false);
const onResize = () => {
    narrow.value = query?.matches ?? false;
};

/** Escape closes the panel when it covers the page, wherever the focus is. */
const onKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && panelShown.value && panelNarrow.value) closeNarrowPanel();
};

onMounted(() => {
    query?.addEventListener('change', onResize);
    window.addEventListener('keydown', onKeydown);
});
onUnmounted(() => {
    query?.removeEventListener('change', onResize);
    window.removeEventListener('keydown', onKeydown);
});

/** Whether the menu is the icon strip right now. */
const rail = computed(() => (mode.value == null ? narrow.value : mode.value === 'rail'));

function toggle() {
    mode.value = rail.value ? 'expanded' : 'rail';
    writeMode(mode.value);
}
</script>

<template>
    <div class="d-flex flex-grow-1 overflow-hidden">
        <nav :id="navId" class="side-nav d-flex flex-column flex-shrink-0 border-end bg-1 overflow-auto" :class="{ 'is-rail': rail }" :aria-label="title">
            <div class="d-flex align-items-center gap-1 p-2 border-bottom" :class="{ 'flex-column': rail }">
                <button
                    type="button"
                    class="btn-text btn-icon btn-sm"
                    :class="{ 'me-auto': !rail }"
                    :aria-expanded="!rail"
                    :aria-controls="navId"
                    :aria-label="rail ? t('ui.sideNav.expand') : t('ui.sideNav.collapse')"
                    :title="rail ? t('ui.sideNav.expand') : t('ui.sideNav.collapse')"
                    @click="toggle"
                >
                    <i class="fa-solid fa-bars" aria-hidden="true"></i>
                </button>
                <slot name="actions" :rail="rail" />
            </div>
            <SideNav :nav-id="navId" :sections="sections" :rail="rail">
                <template v-if="$slots.footer" #footer="{ rail: inRail }"><slot name="footer" :rail="inRail" /></template>
            </SideNav>
        </nav>

        <!-- A column as tall as the window: the page header stays put, and a page that is taller scrolls here. -->
        <div class="flex-grow-1 p-6 d-flex flex-column overflow-auto">
            <router-view />
        </div>

        <!-- The page's right-hand panel (side-panel.ts): a page fills it with <SidePanel>. Always in the page, so the
             panel's content can be moved in; hidden while the page has none, or the person closed it. -->
        <div v-if="panelShown && panelNarrow" class="side-panel-backdrop" aria-hidden="true" @click="closeNarrowPanel"></div>
        <aside id="side-panel" class="side-panel border-start bg-1" :class="{ 'is-narrow': panelNarrow }" :hidden="!panelShown" :aria-label="t('ui.sidePanel.label')"></aside>
    </div>
</template>

<style scoped>
.side-nav {
    width: 15rem;
}

.side-nav.is-rail {
    width: 3.5rem;
}

/* The right-hand panel: beside the page on a wide screen; over it, from the right, on a narrow one. */
.side-panel {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    width: 18rem;
    min-height: 0;
}

.side-panel[hidden] {
    display: none;
}

.side-panel.is-narrow {
    position: fixed;
    inset: 0 0 0 auto;
    z-index: var(--bs-z-drawer, 1045);
    width: min(20rem, 85vw);
    box-shadow: var(--bs-box-shadow-lg, 0 1rem 3rem rgb(0 0 0 / 0.175));
}

.side-panel-backdrop {
    position: fixed;
    inset: 0;
    z-index: calc(var(--bs-z-drawer, 1045) - 1);
    background: rgb(0 0 0 / 0.35);
}
</style>
