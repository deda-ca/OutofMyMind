<script setup lang="ts">
import { ref } from 'vue';
import { useRoute } from 'vue-router';
import { t } from '../i18n/index.ts';
import { appVersion } from '../version.ts';
import { groupBadge, readCollapsed, shownItems, toggleCollapsed, writeCollapsed, type SideNavSection } from './side-nav.ts';

/**
 * A side menu's links, grouped under headings, with the version at the bottom. As the `rail` (see SideNavLayout) only the
 * icons show: the labels and footer are hidden, each group heading becomes a divider line between groups, and each link
 * keeps its name as a tooltip and an accessible name.
 *
 * Each group heading is a button with a caret that opens and closes its group; the choice is remembered per menu
 * (`navId`) in this browser. A closed group still shows the open page's link, and its count on the heading.
 * The rail shows every link: its headings are only dividers.
 */
const props = defineProps<{ navId: string; sections: readonly SideNavSection[]; rail?: boolean }>();

const route = useRoute();
const collapsed = ref(readCollapsed(props.navId));

function toggle(header: string) {
    collapsed.value = toggleCollapsed(collapsed.value, header);
    writeCollapsed(props.navId, collapsed.value);
}

/** Whether a group is closed right now (never in the rail). */
const isClosed = (header: string) => !props.rail && collapsed.value.includes(header);
</script>

<template>
    <div class="d-flex flex-column flex-grow-1 h-100" :class="{ 'is-rail': rail }">
        <div class="list-group list-group-flush">
            <template v-for="section in sections" :key="section.header">
                <!-- In the rail this becomes a divider line between groups (none above the first); its name is the tooltip. -->
                <div v-if="rail" class="list-group-item fw-semibold side-nav-heading" role="separator" :aria-label="t(section.header)" :title="t(section.header)">
                    <span class="side-nav-label">{{ t(section.header) }}</span>
                </div>
                <button
                    v-else
                    type="button"
                    class="list-group-item list-group-item-action fw-semibold side-nav-heading d-flex align-items-center"
                    :aria-expanded="!isClosed(section.header)"
                    @click="toggle(section.header)"
                >
                    <i class="fa-solid fa-chevron-down side-nav-caret me-2" :class="{ 'is-closed': isClosed(section.header) }" aria-hidden="true"></i>
                    <span class="side-nav-label">{{ t(section.header) }}</span>
                    <span v-if="isClosed(section.header) && groupBadge(section) > 0" class="badge theme-danger ms-auto">{{ groupBadge(section) }}</span>
                </button>
                <router-link
                    v-for="item in shownItems(section, isClosed(section.header), route.name)"
                    :key="item.name"
                    :to="{ name: item.name }"
                    class="list-group-item list-group-item-action side-nav-link"
                    :class="{ active: route.name === item.name }"
                    :title="t(item.label)"
                    :aria-label="t(item.label)"
                >
                    <i :class="item.icon" aria-hidden="true"></i>
                    <span class="side-nav-label ms-2">{{ t(item.label) }}</span>
                    <span v-if="item.badge && item.badge.value > 0" class="badge theme-danger side-nav-badge ms-2">{{ item.badge.value }}</span>
                </router-link>
            </template>
        </div>
        <!-- Extra content for the bottom of the open menu (the mini monitor); not rendered in the icon strip. -->
        <div v-if="!rail && $slots.footer" class="mt-auto"><slot name="footer" /></div>
        <!-- The version, kept at the bottom of the panel. Hidden in the icon strip. -->
        <div class="side-nav-footer px-3 py-2 border-top text-sm fg-2" :class="{ 'mt-auto': rail || !$slots.footer }">
            <strong>{{ t('ui.sideNav.version') }}</strong> <em>{{ appVersion }}</em>
        </div>
    </div>
</template>

<style scoped>
.side-nav-link {
    padding-left: 1rem;
}

/* The group headings stand out from the links. */
.side-nav-heading {
    --bs-list-group-bg: var(--bs-bg-2);
    --bs-list-group-action-hover-bg: var(--bs-bg-3);
    --bs-list-group-action-active-bg: var(--bs-bg-3);
}

/* The caret turns to point right when its group is closed. */
.side-nav-caret {
    font-size: 0.7rem;
    transition: transform 0.15s;
}

.side-nav-caret.is-closed {
    transform: rotate(-90deg);
}

@media (prefers-reduced-motion: reduce) {
    .side-nav-caret {
        transition: none;
    }
}

.is-rail .side-nav-label,
.is-rail .side-nav-footer {
    display: none !important;
}

/* The icon strip: each heading is a divider line between two groups, and there is none above the first group. */
.is-rail .side-nav-heading {
    height: 0;
    padding: 0;
    margin: 0.5rem 0.75rem;
    border: 0;
    border-top: 1px solid var(--bs-border-color);
}

.is-rail .side-nav-heading:first-child {
    display: none;
}

/* Icons only: centred, with the same padding on both sides. */
.is-rail .side-nav-link {
    position: relative;
    padding-left: 0;
    padding-right: 0;
    display: flex;
    justify-content: center;
}

.is-rail .side-nav-link i {
    margin: 0 !important;
}

/* The icon strip: the count becomes a small dot on the icon. */
.is-rail .side-nav-badge {
    position: absolute;
    top: 0.35rem;
    right: 0.35rem;
    width: 0.6rem;
    height: 0.6rem;
    padding: 0;
    font-size: 0;
    margin: 0 !important;
}
</style>
