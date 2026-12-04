// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mermaid diagrams in Markdown (docs/conversations.md, Markdown): Mermaid itself is a stand-in here; what is tested is
// what the page does with its SVG and its errors.

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

import { drawDiagram, mermaidConfig, sanitizeSvg, shortMessage } from '../src/components/mermaid-diagrams.ts';
import { renderMarkdown } from '../src/markdown.ts';

function holderFor(markdown: string): HTMLElement {
    const root = document.createElement('div');
    root.innerHTML = renderMarkdown(markdown);
    return root.querySelector<HTMLElement>('.md-mermaid')!;
}

beforeEach(() => {
    mermaid.initialize.mockReset();
    mermaid.render.mockReset();
});

describe('sanitizeSvg', () => {
    it('keeps the drawing and its own styles, references and markers', () => {
        const svg = sanitizeSvg(
            '<svg id="m1" viewBox="0 0 10 10" role="graphics-document document"><style>#m1 .node{fill:#fff;stroke:url(#grad)}</style><defs><marker id="arrow"><path d="M0,0"/></marker></defs><g class="node"><rect width="4" height="4" style="fill:#f9f"/><text x="1" y="2"><tspan>A</tspan></text></g><path d="M0,0 L5,5" marker-end="url(#arrow)"/></svg>'
        );
        expect(svg).toContain('<style>#m1 .node{fill:#fff;stroke:url(#grad)}</style>');
        expect(svg).toContain('marker-end="url(#arrow)"');
        expect(svg).toContain('<tspan>A</tspan>');
        expect(svg).toContain('style="fill:#f9f"');
        expect(svg).toContain('role="graphics-document document"');
    });

    it('strips scripts, event handlers, foreignObject, images and anything that would fetch or leave', () => {
        const svg = sanitizeSvg(
            '<svg><script>alert(1)</script><g onclick="alert(1)" onmouseover="x()"><text>A</text></g><foreignObject><div>html</div></foreignObject>' +
                '<image href="https://example.com/a.png"/><filter><feImage href="https://example.com/b.svg"/></filter>' +
                '<a href="https://example.com"><text>link</text></a><a xlink:href="javascript:alert(1)"><text>js</text></a><use href="#x"/>' +
                '<style>@import url(https://example.com/font.css); .a{background:url(https://example.com/x.png)} .b{fill:url("//example.com/y")}</style>' +
                '<rect style="fill:url(https://example.com/p.svg#p)" fill="url(http://example.com/q#q)"/></svg>'
        );
        expect(svg).not.toMatch(/script|onclick|onmouseover|foreignObject|<div|<image|feImage|<use|example\.com|javascript|@import/i);
        expect(svg).toContain('<text>A</text>');
        expect(svg).toContain('<text>link</text>');
    });
});

describe('mermaidConfig', () => {
    it('draws strictly, as plain SVG text in system fonts, in the app theme, and keeps a diagram from changing that', () => {
        const config = mermaidConfig('dark');
        expect(config).toMatchObject({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme: 'dark', htmlLabels: false });
        expect(config.fontFamily).toContain('system-ui');
        expect(config.secure).toEqual(expect.arrayContaining(['securityLevel', 'htmlLabels', 'themeCSS', 'fontFamily', 'dompurifyConfig']));
        expect(mermaidConfig('light').theme).toBe('default');
    });
});

describe('drawDiagram', () => {
    it('replaces the code with the cleaned drawing, drawn once per source and theme', async () => {
        mermaid.render.mockResolvedValue({ svg: '<svg viewBox="0 0 120 40"><g onclick="x()"><text>A</text></g><script>1</script></svg>' });
        const holder = holderFor('```mermaid\ngraph TD\n  A --> B\n```');
        await drawDiagram(holder, 'light');
        expect(mermaid.render).toHaveBeenCalledWith(expect.stringMatching(/^md-mermaid-\d+$/), 'graph TD\n  A --> B');
        expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({ theme: 'default', securityLevel: 'strict' }));
        expect(holder.classList.contains('is-drawn')).toBe(true);
        expect(holder.querySelector('pre')).toBeNull();
        expect(holder.innerHTML).toContain('<text>A</text>');
        expect(holder.innerHTML).not.toMatch(/script|onclick/);

        // The same text rendered again (a reply still streaming) gets the same drawing without Mermaid.
        const again = holderFor('```mermaid\ngraph TD\n  A --> B\n```');
        await drawDiagram(again, 'light');
        expect(mermaid.render).toHaveBeenCalledTimes(1);
        expect(again.innerHTML).toBe(holder.innerHTML);

        // Another theme draws it again, in that theme.
        await drawDiagram(holder, 'dark');
        expect(mermaid.render).toHaveBeenCalledTimes(2);
        expect(mermaid.initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'dark' }));
    });

    it('keeps the code of a diagram Mermaid cannot parse, with a short note, and never its error picture', async () => {
        mermaid.render.mockRejectedValue(new Error("Parse error on line 2:\n...TD  A --> \n-----------------^\nExpecting 'NODE_STRING', got 'EOF'"));
        const holder = holderFor('```mermaid\ngraph TD\n  A -->\n```');
        await drawDiagram(holder, 'light');
        expect(holder.querySelector('pre code')!.textContent).toBe('graph TD\n  A -->');
        expect(holder.querySelector('svg')).toBeNull();
        expect(holder.classList.contains('is-failed')).toBe(true);
        expect(holder.querySelector('.md-mermaid-error')!.textContent).toBe("This diagram couldn’t be drawn: Parse error on line 2: Expecting 'NODE_STRING', got 'EOF'");
    });
});

describe('shortMessage', () => {
    it('keeps a message in one line, without the picture of where it failed', () => {
        expect(shortMessage(new Error('No diagram type detected matching given configuration for text: foo'))).toBe('No diagram type detected matching given configuration for text: foo');
        expect(shortMessage('x'.repeat(300))).toHaveLength(200);
    });
});
