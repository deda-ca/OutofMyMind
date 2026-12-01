import { describe, expect, it } from 'vitest';
import { audioConstraints, inputsOf } from '../src/components/microphones.ts';

const device = (kind: MediaDeviceKind, deviceId: string, label = ''): Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'> => ({ kind, deviceId, label });

describe('inputsOf', () => {
    it('keeps the audio inputs only, without the default and communications copies Chrome adds', () => {
        const list = inputsOf([
            device('audioinput', 'default', 'Default - Headset'),
            device('audioinput', 'communications', 'Communications - Headset'),
            device('audioinput', 'a', 'Headset'),
            device('audioinput', 'b', 'Webcam'),
            device('audiooutput', 'c', 'Speakers'),
            device('videoinput', 'd', 'Camera')
        ]);
        expect(list).toEqual([
            { id: 'a', label: 'Headset' },
            { id: 'b', label: 'Webcam' }
        ]);
    });

    it('keeps the inputs before the microphone was allowed, unnamed', () => {
        expect(inputsOf([device('audioinput', 'a')])).toEqual([{ id: 'a', label: '' }]);
    });
});

describe('audioConstraints', () => {
    it('asks for the system default when nothing is chosen', () => {
        expect(audioConstraints(null)).not.toHaveProperty('deviceId');
    });

    it('prefers the chosen input, without failing when it is gone', () => {
        expect(audioConstraints('a')).toMatchObject({ deviceId: { ideal: 'a' }, echoCancellation: true, channelCount: 1 });
    });
});
