// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { topModal } from '../src/components/modal-host.ts';

describe('topModal', () => {
    it('finds the last modal dialog that is open, and none when all are closed', () => {
        // jsdom has no :modal: say that an open dialog with `data-modal` is one, as showModal() makes it.
        const matches = Element.prototype.matches;
        vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
            return selector === ':modal' ? this.hasAttribute('data-modal') : matches.call(this, selector);
        });
        document.body.innerHTML = '<dialog id="a" data-modal></dialog><div><dialog id="b" data-modal></dialog></div><dialog id="c"></dialog>';
        expect(topModal()).toBeNull();
        (document.getElementById('a') as HTMLDialogElement).setAttribute('open', '');
        expect(topModal()?.id).toBe('a');
        (document.getElementById('b') as HTMLDialogElement).setAttribute('open', '');
        expect(topModal()?.id).toBe('b');
        (document.getElementById('a') as HTMLDialogElement).removeAttribute('open');
        (document.getElementById('b') as HTMLDialogElement).removeAttribute('open');
        expect(topModal()).toBeNull();
        // An open dialog that isn't modal (show(), not showModal()) leaves the bubble where it is.
        (document.getElementById('c') as HTMLDialogElement).setAttribute('open', '');
        expect(topModal()).toBeNull();
    });
});
