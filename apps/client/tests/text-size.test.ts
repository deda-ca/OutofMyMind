import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZOOMS, useTextSize, zoomKeyStep, zoomStep } from '../src/components/text-size.ts';

describe('text size', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('steps within its sizes', () => {
        expect(zoomStep(1, 1)).toBe(1.15);
        expect(zoomStep(1, -1)).toBe(0.85);
        expect(zoomStep(ZOOMS[0]!, -1)).toBe(ZOOMS[0]);
        expect(zoomStep(ZOOMS.at(-1)!, 1)).toBe(ZOOMS.at(-1));
        expect(zoomStep(1.2, 0)).toBe(1.15);
    });

    it('reads + (or =) and − as a step', () => {
        expect(zoomKeyStep('+')).toBe(1);
        expect(zoomKeyStep('=')).toBe(1);
        expect(zoomKeyStep('-')).toBe(-1);
        expect(zoomKeyStep('a')).toBe(0);
        expect(zoomKeyStep('Escape')).toBe(0);
    });

    it('remembers the size under its own key', () => {
        const saved = new Map<string, string>([['jarvis.todo.zoom', '1.3']]);
        vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
        const todo = useTextSize('jarvis.todo.zoom');
        expect(todo.zoom.value).toBe(1.3);
        todo.setZoom(1);
        expect(saved.get('jarvis.todo.zoom')).toBe('1.5');
        expect(useTextSize('jarvis.reading.zoom').zoom.value).toBe(1);
        const conversation = useTextSize('jarvis.conversation.zoom');
        conversation.setZoom(-1);
        expect(saved.get('jarvis.conversation.zoom')).toBe('0.85');
        expect(saved.get('jarvis.todo.zoom')).toBe('1.5');
    });

    it('keeps the usual size when storage is refused', () => {
        vi.stubGlobal('localStorage', {
            getItem: () => {
                throw new Error('refused');
            },
            setItem: () => {
                throw new Error('refused');
            }
        });
        const size = useTextSize('jarvis.todo.zoom');
        expect(size.zoom.value).toBe(1);
        size.setZoom(-1);
        expect(size.zoom.value).toBe(0.85);
    });
});
