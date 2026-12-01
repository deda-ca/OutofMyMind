import { reactive } from 'vue';

// The sounds of the Jarvis screen (docs/notifications.md, The Jarvis screen), made with Web Audio (no sound files, nothing
// loaded from elsewhere): a ringing timer or alarm beeps — four short beeps, a pause — without a break until it is
// stopped; a reminder chimes once. Browsers keep audio off until the page has been clicked or typed in: until then
// `state.blocked` is true, and the first click or key turns it on.

/** One round of beeps: four, then a pause; repeated while ringing. */
const BEEPS = 4;
const BEEP_S = 0.12;
const GAP_S = 0.08;
const ROUND_MS = 1400;

export class Beeper {
    /** `blocked`: the browser won't play sound until the page is used. */
    readonly state = reactive({ blocked: false });
    private context: AudioContext | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    private readonly onUse = () => this.unlock();

    /** Watches for the first click or key, which lets sound play. */
    public listen(): void {
        if (typeof document === 'undefined') return;
        document.addEventListener('pointerdown', this.onUse, true);
        document.addEventListener('keydown', this.onUse, true);
    }

    public unlisten(): void {
        if (typeof document === 'undefined') return;
        document.removeEventListener('pointerdown', this.onUse, true);
        document.removeEventListener('keydown', this.onUse, true);
    }

    /** Lets sound play (from a click or key). */
    public unlock(): void {
        const context = this.audio();
        if (!context) return;
        void context.resume().then(() => (this.state.blocked = context.state !== 'running'));
    }

    /** Beeps without a break while `on`; quiet otherwise. */
    public ringing(on: boolean): void {
        if (on && !this.timer) {
            this.round();
            this.timer = setInterval(() => this.round(), ROUND_MS);
        } else if (!on && this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    /** Two soft notes: a reminder arrived. */
    public chime(): void {
        const context = this.ready();
        if (!context) return;
        this.tone(context, 660, context.currentTime, 0.18, 0.15);
        this.tone(context, 880, context.currentTime + 0.2, 0.25, 0.15);
    }

    private round(): void {
        const context = this.ready();
        if (!context) return;
        for (let index = 0; index < BEEPS; index++) this.tone(context, 1000, context.currentTime + index * (BEEP_S + GAP_S), BEEP_S, 0.3);
    }

    /** The audio context when it may play; otherwise null, and `blocked` says why. */
    private ready(): AudioContext | null {
        const context = this.audio();
        if (!context) return null;
        if (context.state !== 'running') {
            // Not allowed yet: try (a click may have come), and say so until it is.
            this.state.blocked = true;
            void context.resume().then(() => (this.state.blocked = context.state !== 'running'));
            return null;
        }
        this.state.blocked = false;
        return context;
    }

    private audio(): AudioContext | null {
        if (this.context) return this.context;
        if (typeof window === 'undefined' || typeof window.AudioContext === 'undefined') return null;
        this.context = new window.AudioContext();
        return this.context;
    }

    private tone(context: AudioContext, frequency: number, at: number, length: number, volume: number): void {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        // A short fade in and out, so the beeps don't click.
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(volume, at + 0.01);
        gain.gain.setValueAtTime(volume, at + length - 0.02);
        gain.gain.linearRampToValueAtTime(0, at + length);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + length + 0.01);
    }
}
