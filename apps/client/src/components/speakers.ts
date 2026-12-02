import { reactive } from 'vue';
import { allowMicrophoneNames } from './microphones.ts';

// The speaker Jarvis's voice plays on: the browser's list of audio outputs, and the one chosen, which is the app's (replies,
// read aloud, the alerts and the bubble all play on it) and remembered in this browser. Like the microphones, a browser gives
// the outputs' names only once the microphone has been allowed. Choosing an output needs `setSinkId`, which Chrome and Edge
// have; where it is missing, everything plays on the system's default and the menu says so.

const KEY = 'jarvis.speaker';

/** An audio output. */
export interface Speaker {
    id: string;
    /** Its name as the system gives it; '' until the microphone has been allowed. */
    label: string;
}

/** What can be sent to an output: an audio context or an audio element (`setSinkId`, where the browser has it). */
interface Routable {
    setSinkId?(id: string): Promise<void>;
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

export const speakers = reactive({
    list: [] as Speaker[],
    /** The output chosen; null: the system's default. */
    chosen: saved() as string | null,
    /** This browser can send sound to a chosen output. */
    supported: typeof window !== 'undefined' && typeof window.AudioContext !== 'undefined' && 'setSinkId' in window.AudioContext.prototype
});

/** The outputs now, without the "default" and "communications" entries Chrome adds (the same device twice). */
export function outputsOf(devices: Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>[]): Speaker[] {
    return devices
        .filter((device) => device.kind === 'audiooutput' && device.deviceId !== 'default' && device.deviceId !== 'communications')
        .map((device) => ({ id: device.deviceId, label: device.label }));
}

/** Reads the list again (opening the menu; a device plugged in or out does it too). */
export async function refreshSpeakers(): Promise<void> {
    try {
        speakers.list = outputsOf(await navigator.mediaDevices.enumerateDevices());
    } catch {
        speakers.list = [];
    }
}

/** The outputs have names (the microphone was allowed once). */
export function speakersNamed(): boolean {
    return speakers.list.some((speaker) => speaker.label !== '');
}

/** Asks for the microphone once, so the browser gives the outputs' names too. */
export async function allowSpeakerNames(): Promise<void> {
    await allowMicrophoneNames();
    await refreshSpeakers();
}

/** Picks an output (null: the system's default). */
export function chooseSpeaker(id: string | null): void {
    speakers.chosen = id;
    remember(id);
}

/** The output to play on: the chosen one if the browser lists it, else the default ('') (a chosen one that was unplugged falls back). */
export function sinkId(): string {
    return speakers.chosen !== null && speakers.list.some((speaker) => speaker.id === speakers.chosen) ? speakers.chosen : '';
}

/** Sends `target` to the chosen output. Does nothing where the browser can't; a refusal leaves it on the default. */
export async function routeToSpeaker(target: object): Promise<void> {
    const routable = target as Routable;
    if (!speakers.supported || typeof routable.setSinkId !== 'function') return;
    try {
        await routable.setSinkId(sinkId());
    } catch {
        // The device is gone or not allowed: it plays on the default.
    }
}

/** Keeps the list current while the app is open. */
export function watchSpeakers(): void {
    void refreshSpeakers();
    navigator.mediaDevices?.addEventListener?.('devicechange', () => void refreshSpeakers());
}
