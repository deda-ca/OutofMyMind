import { TELEGRAM_MESSAGE_MAX, escapeHtml, splitMessage } from './client.ts';

// Jarvis's Markdown as Telegram's HTML (docs/telegram.md, Chatting): its tags only (`b`, `i`, `s`, `code`, `pre`, `a`,
// `blockquote`); headings as bold lines, lists with •, a table as monospace, an image as its link, a diagram as code.
// A long reply is split into messages on a block, then a line, then a word; a code block is kept whole where it fits.

/** A message to send: its HTML, and its plain text for when Telegram refuses the HTML. */
export interface TelegramPart {
    html: string;
    plain: string;
}

/** One block of the reply: a paragraph, a list, a heading, a quote, a code block or a table. */
interface Block {
    source: string;
    code?: string;
}

/** Splits Markdown into blocks: code blocks and tables whole, the rest at blank lines. */
function blocks(markdown: string): Block[] {
    const out: Block[] = [];
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    let paragraph: string[] = [];
    const flush = () => {
        if (paragraph.some((line) => line.trim())) out.push({ source: paragraph.join('\n') });
        paragraph = [];
    };
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        const fence = /^\s*(`{3,}|~{3,})/.exec(line);
        if (fence) {
            flush();
            const code: string[] = [];
            const start = index;
            for (index++; index < lines.length && !lines[index]!.trim().startsWith(fence[1]!); index++) code.push(lines[index]!);
            out.push({ source: lines.slice(start, index + 1).join('\n'), code: code.join('\n') });
            continue;
        }
        if (line.trim().startsWith('|')) {
            flush();
            const rows: string[] = [];
            for (; index < lines.length && lines[index]!.trim().startsWith('|'); index++) rows.push(lines[index]!);
            index--;
            out.push({ source: rows.join('\n'), code: table(rows) });
            continue;
        }
        if (!line.trim()) flush();
        else paragraph.push(line);
    }
    flush();
    return out;
}

/** A Markdown table as aligned monospace lines; the line under the header left out. */
function table(rows: string[]): string {
    const cells = rows
        .filter((row) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(row))
        .map((row) =>
            row
                .trim()
                .replace(/^\|/, '')
                .replace(/(?<!\\)\|$/, '')
                .split(/(?<!\\)\|/)
                .map((cell) => plainInline(cell.trim().replace(/\\\|/g, '|')))
        );
    const widths: number[] = [];
    for (const row of cells) row.forEach((cell, at) => (widths[at] = Math.max(widths[at] ?? 0, cell.length)));
    return cells
        .map((row) =>
            row
                .map((cell, at) => cell.padEnd(widths[at] ?? 0))
                .join('  ')
                .trimEnd()
        )
        .join('\n');
}

/** One block as Telegram's HTML. */
function blockHtml(block: Block): string {
    if (block.code !== undefined) return `<pre>${escapeHtml(block.code)}</pre>`;
    const lines = block.source.split('\n');
    if (lines.every((line) => /^\s*>/.test(line))) return `<blockquote>${lines.map((line) => inline(line.replace(/^\s*>\s?/, ''))).join('\n')}</blockquote>`;
    return lines.map(lineHtml).join('\n');
}

/** A line of a paragraph: a heading bold, a list item with •, a rule as a line, else its text. */
function lineHtml(line: string): string {
    const heading = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) return `<b>${inline(heading[1]!)}</b>`;
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return '———';
    const item = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (item) {
        const depth = Math.floor(item[1]!.replace(/\t/g, '    ').length / 2);
        const mark = /\d/.test(item[2]!) ? item[2]! : item[3] !== undefined ? (item[3] === ' ' ? '☐' : '☑') : '•';
        return `${'  '.repeat(depth)}${mark} ${inline(item[4]!)}`;
    }
    return inline(line);
}

/** Inline Markdown as HTML: code spans, links and images, bold, italic and struck text. */
function inline(text: string): string {
    const kept: string[] = [];
    const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
    let out = text
        .replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_match, _ticks: string, code: string) => keep(`<code>${escapeHtml(code.trim())}</code>`))
        .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_match, alt: string, url: string) => keep(link(url, alt || url)))
        .replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_match, label: string, url: string) => keep(link(url, label)))
        .replace(/<?(https?:\/\/[^\s<>]+[^\s<>.,;:!?)\]'"])>?/g, (_match, url: string) => keep(link(url, url)));
    out = emphasis(escapeHtml(out));
    return out.replace(/\u0000(\d+)\u0000/g, (_match, at: string) => kept[Number(at)]!);
}

/** A link; its label with emphasis, its address escaped for an attribute. */
function link(url: string, label: string): string {
    if (!/^(https?|mailto|tg):/i.test(url)) return emphasis(escapeHtml(label));
    return `<a href="${escapeHtml(url).replace(/"/g, '&quot;')}">${emphasis(escapeHtml(label))}</a>`;
}

/** Bold, struck and italic text, in already escaped text. */
function emphasis(text: string): string {
    return text
        .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<b>$1</b>')
        .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<b>$2</b>')
        .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<s>$1</s>')
        .replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*(?![*\w])/g, '$1<i>$2</i>')
        .replace(/(^|[^\w])_(?=[^\s_])([^_]*?[^\s_])_(?!\w)/g, '$1<i>$2</i>');
}

/** Inline Markdown as plain text: the marks taken out, a link as its label and address. */
function plainInline(text: string): string {
    return text
        .replace(/`+([^`]+)`+/g, '$1')
        .replace(/!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_match, label: string, url: string) => (label && label !== url ? `${label} (${url})` : url))
        .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, '$1$2')
        .replace(/~~([^~]+)~~/g, '$1');
}

/** One block as plain text, for when Telegram refuses its HTML. */
function blockPlain(block: Block): string {
    return block.code ?? block.source;
}

/**
 * A reply as Telegram messages: its blocks rendered and put together up to `max` characters each, a block too long for
 * one message split at a line, then a word (a code block's lines kept in code).
 */
export function telegramParts(markdown: string, max = TELEGRAM_MESSAGE_MAX): TelegramPart[] {
    const pieces: TelegramPart[] = [];
    for (const block of blocks(markdown)) {
        const html = blockHtml(block);
        if (html.length <= max) {
            pieces.push({ html, plain: blockPlain(block) });
            continue;
        }
        // Too long for one message: its text in pieces, each rendered on its own (escaping makes HTML longer: room is left).
        const room = Math.floor(max * 0.6);
        if (block.code !== undefined) for (const part of splitMessage(block.code, room)) pieces.push({ html: `<pre>${escapeHtml(part)}</pre>`, plain: part });
        else for (const part of splitMessage(block.source, room)) pieces.push({ html: blockHtml({ source: part }).slice(0, max), plain: part });
    }
    const parts: TelegramPart[] = [];
    for (const piece of pieces) {
        const last = parts.at(-1);
        if (last && last.html.length + 2 + piece.html.length <= max) {
            last.html += `\n\n${piece.html}`;
            last.plain += `\n\n${piece.plain}`;
        } else parts.push({ ...piece });
    }
    return parts.length ? parts : [{ html: escapeHtml(markdown.trim()) || '…', plain: markdown.trim() || '…' }];
}
