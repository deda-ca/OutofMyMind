// The hands-free chimes (docs/hands-free.md, Modes): a rising one when Jarvis wakes, a falling one when it goes to sleep.
// Made with Web Audio, two short soft notes, so nothing is loaded from anywhere.

/** Which chime: waking (rising) or going to sleep (falling). */
export type ChimeKind = 'wake' | 'sleep';

/** The two notes, in Hz: a fifth apart (A5, E6). */
const LOW = 880;
const HIGH = 1318.5;
/** Each note's length, and the gap from one to the next, in seconds. */
const NOTE_S = 0.16;
const STEP_S = 0.09;
/** How loud: soft, under what Jarvis says. */
const PEAK = 0.15;

/** Plays a chime on `context` (its speakers). A context the browser holds (suspended) plays it once it lets sound start. */
export function playChime(context: AudioContext, kind: ChimeKind): void {
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    const notes = kind === 'wake' ? [LOW, HIGH] : [HIGH, LOW];
    const start = context.currentTime + 0.01;
    notes.forEach((frequency, index) => {
        const at = start + index * STEP_S;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(PEAK, at + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + NOTE_S);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + NOTE_S + 0.02);
    });
}
