import { describe, expect, it } from 'vitest';

import { modelsText } from '../src/pages/ai/common/models-text.ts';

// The models dialog's words (docs/engine-plugins.md): the kind's own where it has them, else the dialog's.

describe('modelsText', () => {
    it('gives llama.cpp its own words, a plugin kind its plugin’s, and the rest the dialog’s', () => {
        expect(modelsText('llamacpp')('model')).toBe('Model file (.gguf)');
        expect(modelsText('basalt', 'basalt')('model')).toBe('Model file (.basalt)');
        expect(modelsText('basalt', 'basalt')('keyPlaceholder')).toBe('max-context');
        // A word the kind doesn't have is the dialog's.
        expect(modelsText('basalt', 'basalt')('save')).toBe('Save');
        expect(modelsText('rock', null)('model')).toBe('Model file');
        expect(modelsText('llamacpp')('restart', { name: 'Llama' })).toContain('Stop and start Llama');
    });
});
