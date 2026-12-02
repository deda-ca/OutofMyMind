import { describe, expect, it } from 'vitest';
import { outputsOf } from '../src/components/speakers.ts';

const device = (kind: MediaDeviceKind, deviceId: string, label = ''): Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'> => ({ kind, deviceId, label });

describe('outputsOf', () => {
    it('keeps the audio outputs only, without the default and communications copies Chrome adds', () => {
        const list = outputsOf([
            device('audiooutput', 'default', 'Default - Speakers'),
            device('audiooutput', 'communications', 'Communications - Speakers'),
            device('audiooutput', 'a', 'Speakers'),
            device('audiooutput', 'b', 'Headset'),
            device('audioinput', 'c', 'Microphone'),
            device('videoinput', 'd', 'Camera')
        ]);
        expect(list).toEqual([
            { id: 'a', label: 'Speakers' },
            { id: 'b', label: 'Headset' }
        ]);
    });

    it('keeps the outputs before the microphone was allowed, unnamed', () => {
        expect(outputsOf([device('audiooutput', 'a')])).toEqual([{ id: 'a', label: '' }]);
    });
});
