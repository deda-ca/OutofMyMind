// A tool call written as text instead of made (docs/tools.md, The loop): when the engine doesn't parse a model's
// tool-call format, the model's markup (`<tool_call>`, Qwen's `<function=…>`) arrives as text. From there on, nothing of
// the text is shown or spoken. v1 learned this the hard way.

/** Where such markup starts. */
const MARKUP = /<tool_call>|<function=|<\/?tool_call/;
/** The starts of it, to hold back a `<…` at the end of a piece that may become one. */
const STARTS = ['<tool_call>', '<function=', '</tool_call'];

/**
 * Passes text on, a piece at a time, until tool-call markup turns up; from there on, nothing. A trailing `<…` that could
 * still become markup is held back until the next piece (or `flush`) says whether it is.
 */
export class ToolMarkupFilter {
    /** Markup turned up: the rest of the reply's text is dropped. */
    leaked = false;
    private held = '';

    /** The part of `piece` that can be shown now. */
    public push(piece: string): string {
        if (this.leaked) return '';
        const text = this.held + piece;
        this.held = '';
        const at = text.search(MARKUP);
        if (at !== -1) {
            this.leaked = true;
            return text.slice(0, at).replace(/\s+$/, '');
        }
        const lt = text.lastIndexOf('<');
        if (lt !== -1) {
            const tail = text.slice(lt);
            if (STARTS.some((start) => start.startsWith(tail) && tail.length < start.length)) {
                // The space before it too: dropped with it if it turns out to be markup.
                let from = lt;
                while (from > 0 && /\s/.test(text[from - 1]!)) from--;
                this.held = text.slice(from);
                return text.slice(0, from);
            }
        }
        return text;
    }

    /** The end of the text: what was held back was just text after all. */
    public flush(): string {
        const held = this.leaked ? '' : this.held;
        this.held = '';
        return held;
    }
}
