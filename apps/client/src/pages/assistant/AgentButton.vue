<script setup lang="ts">
import type { Agent, Id } from '@jarvis/api';
import { t } from '../../i18n/index.ts';

/**
 * The agent that replies in a conversation, as one borderless button (its icon, its name and a caret) whose bubble,
 * above it, lists the agents. It knows nothing of where the choice is kept: it shows what it is given and says which one
 * was picked.
 */
const props = defineProps<{
    agents: Agent[];
    /** The agent in use, null for none. */
    agent: Agent | null;
    disabled?: boolean;
    /** Where the bubble opens (Bootstrap's placement). */
    placement?: string;
}>();

const emit = defineEmits<{ choose: [id: Id] }>();

const title = (): string => props.agent?.description || t('assistant.conversation.agentTitle');
</script>

<template>
    <div class="d-inline-block agent-picker">
        <button
            type="button"
            class="btn-text btn-sm agent-button"
            data-bs-toggle="menu"
            :data-bs-placement="props.placement ?? 'top-start'"
            aria-expanded="false"
            :disabled="props.disabled"
            :title="title()"
            :aria-label="`${t('assistant.conversation.agentLabel')}: ${props.agent?.name ?? ''}`"
        >
            <span v-if="props.agent?.icon" aria-hidden="true">{{ props.agent.icon }}</span><span class="text-truncate" :class="{ 'ms-1': props.agent?.icon }">{{ props.agent?.name }}</span
            ><i class="fa-solid fa-caret-up ms-1 text-xs" aria-hidden="true"></i>
        </button>
        <div class="menu agent-menu">
            <button
                v-for="item in props.agents"
                :key="item._id"
                type="button"
                class="menu-item"
                :class="{ active: item._id === props.agent?._id }"
                :title="item.description || undefined"
                @click="emit('choose', item._id)"
            >
                <span class="agent-icon" aria-hidden="true">{{ item.icon }}</span>{{ item.name }}
            </button>
        </div>
    </div>
</template>

<style scoped>
/* Above the sticky table headers and the floating player (Bootstrap's sticky is 1010, a menu 1000). */
.menu {
    --bs-menu-zindex: var(--bs-z-popover);
}

.agent-picker {
    max-width: 100%;
}

.agent-button {
    display: inline-flex;
    align-items: center;
    max-width: min(16rem, 100%);
}

.agent-menu {
    min-width: 12rem;
}

.agent-icon {
    display: inline-block;
    min-width: 1.25rem;
}
</style>
