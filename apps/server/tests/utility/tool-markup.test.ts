import { describe, expect, it } from 'vitest';

import { ToolMarkupFilter } from '../../src/utility/tool-markup.ts';

/** Feeds the pieces through a filter; returns what was let through, and whether markup turned up. */
function feed(pieces: string[]): { text: string; leaked: boolean } {
    const filter = new ToolMarkupFilter();
    let text = '';
    for (const piece of pieces) text += filter.push(piece);
    text += filter.flush();
    return { text, leaked: filter.leaked };
}

describe('ToolMarkupFilter', () => {
    it('lets ordinary text through, including a < that is not markup', () => {
        expect(feed(['Hello ', 'world.'])).toEqual({ text: 'Hello world.', leaked: false });
        expect(feed(['1 <', ' 2 and a <b>tag</b>'])).toEqual({ text: '1 < 2 and a <b>tag</b>', leaked: false });
        // Held back at the end of a piece, then let through when the reply ends.
        expect(feed(['a <too'])).toEqual({ text: 'a <too', leaked: false });
        expect(feed(['x <'])).toEqual({ text: 'x <', leaked: false });
    });

    it('drops everything from tool-call markup on, even split across pieces', () => {
        expect(feed(['Let me check. <tool_call>{"name":"x"}</tool_call> more'])).toEqual({ text: 'Let me check.', leaked: true });
        expect(feed(['Sure. <to', 'ol_call>', '{"name"', ':"x"} and after'])).toEqual({ text: 'Sure.', leaked: true });
        expect(feed(['<function=notes__write>', '<parameter=path>'])).toEqual({ text: '', leaked: true });
        expect(feed(['ok </tool_call>'])).toEqual({ text: 'ok', leaked: true });
    });
});
