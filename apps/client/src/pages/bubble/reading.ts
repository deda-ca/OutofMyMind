// The reading as the Jarvis bubble shows it (docs/bubble.md, Step 4): what is read (not a conversation's message, which
// the bubble shows as itself speaking), where, whether its page is open, and why it stopped when a sentence couldn't be
// said. One object, made by the bubble and given to its ring, arc, chip and panel.
import { computed, reactive, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { errorMessage } from '../../api/errors.ts';
import { onItsPage, ringProgress } from '../../components/bubble-reading.ts';
import type { ReadSource } from '../../components/read-aloud.ts';
import { isMessage } from '../../components/reading-hold.ts';
import { t } from '../../i18n/index.ts';
import { useSpeech } from '../../speech.ts';

export function useBubbleReading() {
    const { reader } = useSpeech();
    const route = useRoute();
    const router = useRouter();

    /** The reading's own page is the one open: its own player is there. */
    function onPage(source: ReadSource): boolean {
        if (!source.route) return false;
        try {
            return onItsPage(router.resolve(source.route), route);
        } catch {
            return false;
        }
    }

    const source = computed(() => (isMessage(reader.source.value) ? null : reader.source.value));
    const position = computed(() => (source.value ? reader.position() : null));
    const playing = computed(() => source.value !== null && !reader.paused.value);
    /** ⏮ ⏭: a reading by itself of more than one sentence (a stream can't step). */
    const stepping = computed(() => source.value !== null && !reader.following() && (position.value?.sentences ?? 0) > 1);
    const atStart = computed(() => !stepping.value || position.value?.sentence === 0);
    const atEnd = computed(() => !stepping.value || (position.value !== null && position.value.sentence >= position.value.sentences - 1));

    // Reading stopped because a sentence could not be said: kept (the reading is gone) until closed.
    const failed = shallowRef<{ title: string; route: ReadSource['route']; message: string } | null>(null);
    let last: ReadSource | null = null;
    watch(source, (now) => {
        if (now) {
            last = now;
            failed.value = null;
        }
    });
    // A conversation's message took over: what was read stopped, and its error is the conversation's.
    watch(
        () => reader.source.value,
        (now) => {
            if (isMessage(now)) last = null;
        }
    );
    watch(reader.error, (error) => {
        if (error && last && !onPage(last)) failed.value = { title: last.title, route: last.route, message: errorMessage(error) };
    });

    const title = computed(() => source.value?.title || failed.value?.title || t('ui.bubbleReading.untitled'));
    const link = computed(() => source.value?.route ?? failed.value?.route ?? null);
    const where = computed(() => {
        const at = position.value;
        return at && at.sentences ? t('ui.bubbleReading.position', { sentence: at.sentence + 1, sentences: at.sentences }) : '';
    });

    return reactive({
        source,
        position,
        playing,
        atStart,
        atEnd,
        failed,
        title,
        link,
        where,
        /** How much of the ring is filled; null when nothing is read. */
        progress: computed(() => (source.value ? (ringProgress(position.value) ?? 0) : null)),
        /** The title chip beside the bubble: a reading whose page isn't open, or one that failed. */
        chip: computed(() => (source.value !== null && !onPage(source.value)) || failed.value !== null),
        /** Play or pause. A click: sound may start again. */
        toggle(): void {
            if (reader.paused.value) reader.resume();
            else reader.pause();
        },
        step(delta: number): void {
            reader.step(delta);
        },
        /** Stop keeps the place (the source's `progress`). */
        stop(): void {
            reader.stop();
        },
        dismiss(): void {
            failed.value = null;
        }
    });
}

export type BubbleReading = ReturnType<typeof useBubbleReading>;
