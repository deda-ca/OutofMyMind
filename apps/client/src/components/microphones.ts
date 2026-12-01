import { reactive } from 'vue';

// The microphone dictation listens with (docs/dictation.md, The microphone): the browser's list of audio inputs, and the one
// chosen, which is the app's (Conversations, the bubble and the alerts all listen with it) and remembered in this browser.
// A browser gives the inputs' names only once the microphone has been allowed, so before that they are "Microphone 1".

const KEY = 'jarvis.microphone';

/** An audio input. */
export interface Microphone {
    id: string;
    /** Its name as the system gives it; '' until the microphone has been allowed. */
    label: string;
}

function saved(): string | null {
    try {
        return localStorage.getItem(KEY);
    } catch {
        return null;
    }
}

function remember(id: string | null): void {
    try {
        if (id === null) localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, id);
    } catch {
        // Blocked storage: the choice lasts until the page is closed.
    }
}

export const microphones = reactive({
    list: [] as Microphone[],
    /** The input chosen; null: the system's default. */
    chosen: saved() as string | null
});

/** The inputs now, without the "default" and "communications" entries Chrome adds (the same device twice). */
export function inputsOf(devices: Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>[]): Microphone[] {
    return devices
        .filter((device) => device.kind === 'audioinput' && device.deviceId !== 'default' && device.deviceId !== 'communications')
        .map((device) => ({ id: device.deviceId, label: device.label }));
}

/** Reads the list again (opening the menu; a device plugged in or out does it too). */
export async function refreshMicrophones(): Promise<void> {
    try {
        microphones.list = inputsOf(await navigator.mediaDevices.enumerateDevices());
    } catch {
        microphones.list = [];
    }
}

/** The inputs have names (the microphone was allowed once). */
export function named(): boolean {
    return microphones.list.some((microphone) => microphone.label !== '');
}

/** Asks for the microphone once and lets it go, so the browser gives the inputs' names. */
export async function allowMicrophoneNames(): Promise<void> {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const track of stream.getTracks()) track.stop();
    } catch {
        // Refused: the inputs stay unnamed.
    }
    await refreshMicrophones();
}

/** Picks an input (null: the system's default). */
export function chooseMicrophone(id: string | null): void {
    microphones.chosen = id;
    remember(id);
}

/** What `getUserMedia` is asked for: voice settings, and the chosen input when there is one (`ideal`, so a device that is gone falls back to the default). */
export function audioConstraints(chosen: string | null = microphones.chosen): MediaTrackConstraints {
    return { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(chosen ? { deviceId: { ideal: chosen } } : {}) };
}

/** Keeps the list current while the app is open. */
export function watchMicrophones(): void {
    void refreshMicrophones();
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void refreshMicrophones());
}
