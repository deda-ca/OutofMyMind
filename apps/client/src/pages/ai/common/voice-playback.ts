import { onUnmounted, ref } from 'vue';
import { api } from '../../../api/index.ts';
import { errorMessage } from '../../../api/errors.ts';
import { SpeechPlayer } from '../../../components/speech-player.ts';
import { t } from '../../../i18n/index.ts';

/**
 * Listening to a voice (docs/voices.md): its recording, or a sentence said with it and the chosen model. One sound at a
 * time. Used by the library's table and by the voice dialog; each makes its own.
 */
export function useVoicePlayback() {
    const busy = ref<string | null>(null);
    const error = ref('');
    const player = new SpeechPlayer();
    let recording: HTMLAudioElement | null = null;
    let recordingUrl = '';

    function stop(): void {
        player.stop();
        recording?.pause();
        recording = null;
        if (recordingUrl) URL.revokeObjectURL(recordingUrl);
        recordingUrl = '';
    }
    onUnmounted(() => {
        stop();
        player.close();
    });

    async function listen(name: string): Promise<void> {
        stop();
        busy.value = `listen:${name}`;
        try {
            const wav = await api.voice.audio(name);
            recordingUrl = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
            recording = new Audio(recordingUrl);
            await recording.play();
            error.value = '';
        } catch (caught) {
            error.value = errorMessage(caught);
        } finally {
            busy.value = null;
        }
    }

    async function tryVoice(name: string): Promise<void> {
        stop();
        // A click: the moment the browser lets sound start.
        player.unlock();
        busy.value = `try:${name}`;
        try {
            player.play(await api.voice.speak(t('ai.voice.trySentence'), name));
            error.value = '';
        } catch (caught) {
            error.value = errorMessage(caught);
        } finally {
            busy.value = null;
        }
    }

    return { busy, error, stop, listen, tryVoice };
}
