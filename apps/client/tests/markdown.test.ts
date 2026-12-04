// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isClosedFence, renderMarkdown } from '../src/markdown.ts';

describe('renderMarkdown', () => {
    it('formats GitHub-style Markdown, keeping single line breaks', () => {
        const html = renderMarkdown('# Title\n\n**bold** and `code`\nnext line\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- one\n- two\n\n```\nblock\n```');
        expect(html).toContain('<h1>Title</h1>');
        expect(html).toContain('<strong>bold</strong>');
        expect(html).toContain('<code>code</code><br>next line');
        expect(html).toContain('<table>');
        expect(html).toContain('<li>one</li>');
        expect(html).toContain('<pre><code>block');
    });

    it('removes scripts, event handlers, styles and forms', () => {
        const html = renderMarkdown('<script>alert(1)</script><b onclick="alert(1)" style="color:red">x</b><style>p{}</style><form><input></form><iframe src="https://example.com"></iframe>');
        expect(html).not.toMatch(/script|onclick|style|form|input|iframe/i);
        expect(html).toContain('<b>x</b>');
    });

    it('shows a task as a box (a span: inputs are removed), which only a file can tick', () => {
        const html = renderMarkdown('- [ ] eggs\n- [x] milk\n- bread');
        expect(html).not.toContain('<input');
        expect(html).toContain('<span class="md-task" role="checkbox" aria-checked="false" aria-disabled="true"></span> eggs');
        expect(html).toContain('aria-checked="true"');
        expect(html).not.toContain('tabindex');
        expect(html).toContain('<li>bread</li>');
        expect(renderMarkdown('- [ ] eggs', { localImages: true })).not.toContain('tabindex');
        const file = renderMarkdown('- [ ] eggs', { file: true });
        expect(file).toContain('<span class="md-task" role="checkbox" aria-checked="false" tabindex="0"></span> eggs');
    });

    it('drops javascript: links and opens the others in a new tab', () => {
        expect(renderMarkdown('[bad](javascript:alert(1))')).not.toContain('javascript');
        expect(renderMarkdown('<a href="javascript:alert(1)">bad</a>')).not.toContain('javascript');
        const good = renderMarkdown('[good](https://example.com/page)');
        expect(good).toContain('href="https://example.com/page"');
        expect(good).toContain('target="_blank"');
        expect(good).toContain('rel="noopener noreferrer"');
    });

    it('loads nothing from elsewhere: an image becomes a link, and media and SVG are removed', () => {
        const markdownImage = renderMarkdown('![a cat](https://example.com/cat.png)');
        expect(markdownImage).not.toContain('<img');
        expect(markdownImage).toContain('<a href="https://example.com/cat.png"');
        expect(markdownImage).toContain('>a cat</a>');
        const raw = renderMarkdown(
            '<img src="https://example.com/x.png"><video src="https://example.com/v.mp4"></video><svg><image href="https://example.com/i.png"/></svg><p background="https://example.com/b.png">p</p>'
        );
        expect(raw).not.toContain('example.com');
    });

    it('escapes an image description so it cannot add HTML', () => {
        const html = renderMarkdown('![<b onmouseover=alert(1)>x</b>](https://example.com/a.png)');
        expect(html).not.toContain('<b');
        expect(html).toContain('&lt;b onmouseover=alert(1)&gt;x&lt;/b&gt;</a>');
    });

    it('leaves an image at a path as a placeholder for a file, and one on the web as a link', () => {
        const local = renderMarkdown('![Soup](recipes/images/soup.jpg) and ![web](https://example.com/a.png)', { file: true });
        expect(local).toContain('<span class="md-image" data-src="recipes/images/soup.jpg" role="img" aria-label="Soup"></span>');
        expect(local).toContain('<a href="https://example.com/a.png"');
        expect(local).not.toContain('<img');
        // A message keeps every image a link, unless its page shows workspace images.
        expect(renderMarkdown('![Soup](recipes/images/soup.jpg)')).toContain('<a href="recipes/images/soup.jpg"');
        // A quote in the path can't end the attribute.
        const quoted = renderMarkdown('![x](<a" onerror="b.png>)', { file: true });
        const holder = new DOMParser().parseFromString(quoted, 'text/html').querySelector('.md-image')!;
        expect(holder.getAttributeNames().sort()).toEqual(['aria-label', 'class', 'data-src', 'role']);
        expect(holder.getAttribute('data-src')).toBe('a" onerror="b.png');
    });

    it('in a message whose page shows workspace images, leaves an image at a path as a placeholder and one on the web a link', () => {
        const html = renderMarkdown(
            '![Soup](recipes/images/soup.jpg) ![top](/photos/cat.png) ![web](https://example.com/a.png) ![other](//example.com/b.png) ![data](data:image/png;base64,AAAA) <img src="photos/cat.png">',
            { localImages: true }
        );
        const page = new DOMParser().parseFromString(html, 'text/html');
        expect([...page.querySelectorAll<HTMLElement>('.md-image')].map((holder) => holder.dataset.src)).toEqual(['recipes/images/soup.jpg', '/photos/cat.png']);
        // A `data:` image is a link without its address (DOMPurify drops it).
        expect([...page.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual(['https://example.com/a.png', '//example.com/b.png', null]);
        // Raw <img> is still removed, and nothing is loaded from elsewhere.
        expect(page.querySelector('img')).toBeNull();
        expect(html).not.toContain('data:');
    });

    it('leaves a closed mermaid block as a placeholder holding its code, escaped; other code blocks as they were', () => {
        const html = renderMarkdown('```mermaid\ngraph TD\n  A["<b>a</b> & b"] --> B\n```\n\n```js\nlet a = 1;\n```');
        expect(html).toContain('<div class="md-mermaid"><pre><code class="language-mermaid">graph TD\n  A["&lt;b&gt;a&lt;/b&gt; &amp; b"] --&gt; B</code></pre></div>');
        expect(html).toContain('<pre><code class="language-js">let a = 1;\n</code></pre>');
        // Any fence, in a file too.
        expect(renderMarkdown('~~~~ Mermaid\npie\n~~~~', { file: true })).toContain('<div class="md-mermaid">');
    });

    it('keeps a mermaid block still being written (no closing fence yet) as code, not a diagram', () => {
        expect(renderMarkdown('Here:\n\n```mermaid\ngraph TD\n  A --> B')).not.toContain('md-mermaid');
        expect(renderMarkdown('```mermaid\ngraph TD\n```` not yet')).not.toContain('md-mermaid');
        expect(renderMarkdown('````mermaid\ngraph TD\n```')).not.toContain('md-mermaid');
        expect(isClosedFence('```mermaid\ngraph TD\n```\n')).toBe(true);
        expect(isClosedFence('```mermaid\ngraph TD\n~~~')).toBe(false);
        expect(isClosedFence('```mermaid')).toBe(false);
    });

    it('still removes SVG written in the text', () => {
        const html = renderMarkdown('<svg onload="alert(1)"><script>alert(1)</script><circle r="4"/></svg> and ```mermaid``` inline');
        expect(html).not.toMatch(/svg|circle|script|onload/i);
        expect(html).not.toContain('md-mermaid');
    });
});
