const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

function safeUrl(rawValue, baseUrl, allowMailto = true) {
    const raw = String(rawValue || '').trim().replace(/^<|>$/g, '');
    if (!raw || /[\u0000-\u001f]/.test(raw)) return null;
    if (/^(?:javascript|vbscript|data):/i.test(raw)) return null;
    try {
        const url = new URL(raw, baseUrl);
        const allowed = allowMailto ? ['http:', 'https:', 'mailto:', 'tel:', 'file:'] : ['http:', 'https:', 'file:'];
        return allowed.includes(url.protocol) ? url.href : null;
    } catch {
        return null;
    }
}

function readBracket(text, start, open = '[', close = ']') {
    if (text[start] !== open) return null;
    let depth = 0;
    for (let index = start; index < text.length; index++) {
        if (text[index] === '\\') { index++; continue; }
        if (text[index] === open) depth++;
        else if (text[index] === close) {
            depth--;
            if (depth === 0) return { value: text.slice(start + 1, index), end: index + 1 };
        }
    }
    return null;
}

function parseLinkTarget(text, start) {
    if (text[start] !== '(') return null;
    let depth = 0;
    let end = -1;
    for (let index = start; index < text.length; index++) {
        if (text[index] === '\\') { index++; continue; }
        if (text[index] === '(') depth++;
        else if (text[index] === ')') {
            depth--;
            if (depth === 0) { end = index; break; }
        }
    }
    if (end < 0) return null;
    const inner = text.slice(start + 1, end).trim();
    let destination = inner;
    let title = '';
    const titleMatch = inner.match(/^(<[^>]*>|(?:\\.|[^\s])+?)(?:\s+["']([\s\S]*)["'])?$/);
    if (titleMatch) {
        destination = titleMatch[1].replace(/^<|>$/g, '').replace(/\\([()])/g, '$1');
        title = titleMatch[2] || '';
    }
    return { destination, title, end: end + 1 };
}

function findClosingDelimiter(text, delimiter, start) {
    let index = start;
    while ((index = text.indexOf(delimiter, index)) !== -1) {
        if (index === 0 || text[index - 1] !== '\\') return index;
        index += delimiter.length;
    }
    return -1;
}

function renderInline(source, baseUrl) {
    const text = String(source || '');
    let html = '';
    let index = 0;

    while (index < text.length) {
        if (text[index] === '\\' && index + 1 < text.length) {
            html += escapeHtml(text[index + 1]);
            index += 2;
            continue;
        }

        if (text[index] === '`') {
            let ticks = 1;
            while (text[index + ticks] === '`') ticks++;
            const delimiter = '`'.repeat(ticks);
            const close = findClosingDelimiter(text, delimiter, index + ticks);
            if (close >= 0) {
                const code = text.slice(index + ticks, close).replace(/\n/g, ' ').replace(/^ | $/g, value => value);
                html += `<code>${escapeHtml(code)}</code>`;
                index = close + ticks;
                continue;
            }
        }

        const isImage = text[index] === '!' && text[index + 1] === '[';
        if (isImage || text[index] === '[') {
            const labelStart = isImage ? index + 1 : index;
            const label = readBracket(text, labelStart);
            if (label && text[label.end] === '(') {
                const target = parseLinkTarget(text, label.end);
                if (target) {
                    const href = safeUrl(target.destination, baseUrl, !isImage);
                    if (isImage) {
                        if (href) {
                            const title = target.title ? ` title="${escapeHtml(target.title)}"` : '';
                            html += `<img src="${escapeHtml(href)}" alt="${escapeHtml(label.value)}"${title} loading="lazy">`;
                        } else {
                            html += escapeHtml(label.value);
                        }
                    } else if (href) {
                        const external = /^https?:/i.test(href);
                        const targetAttrs = external ? ' target="_blank" rel="noopener noreferrer"' : '';
                        const title = target.title ? ` title="${escapeHtml(target.title)}"` : '';
                        html += `<a href="${escapeHtml(href)}"${targetAttrs}${title}>${renderInline(label.value, baseUrl)}</a>`;
                    } else {
                        html += renderInline(label.value, baseUrl);
                    }
                    index = target.end;
                    continue;
                }
            }
        }

        if (text[index] === '<') {
            const autoLink = text.slice(index).match(/^<(https?:\/\/[^\s>]+|mailto:[^\s>]+)>/i);
            if (autoLink) {
                const href = safeUrl(autoLink[1], baseUrl);
                if (href) {
                    html += `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(autoLink[1])}</a>`;
                    index += autoLink[0].length;
                    continue;
                }
            }
        }

        const bareUrl = text.slice(index).match(/^https?:\/\/[^\s<]+[^\s<.,;:!?)\]]/i);
        if (bareUrl) {
            const href = safeUrl(bareUrl[0], baseUrl);
            if (href) {
                html += `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(bareUrl[0])}</a>`;
                index += bareUrl[0].length;
                continue;
            }
        }

        const delimiters = [
            { token: '**', tag: 'strong' }, { token: '__', tag: 'strong' },
            { token: '~~', tag: 'del' }, { token: '*', tag: 'em' }, { token: '_', tag: 'em' }
        ];
        let formatted = false;
        for (const { token, tag } of delimiters) {
            if (!text.startsWith(token, index)) continue;
            const close = findClosingDelimiter(text, token, index + token.length);
            if (close <= index + token.length) continue;
            const inner = text.slice(index + token.length, close);
            if (!inner.trim()) continue;
            html += `<${tag}>${renderInline(inner, baseUrl)}</${tag}>`;
            index = close + token.length;
            formatted = true;
            break;
        }
        if (formatted) continue;

        html += escapeHtml(text[index]);
        index++;
    }
    return html;
}

function parseListMarker(line) {
    const match = String(line).match(/^(\s*)([-+*]|\d+[.)])\s+(.*)$/);
    if (!match) return null;
    return {
        indent: match[1].replace(/\t/g, '    ').length,
        ordered: /^\d/.test(match[2]),
        content: match[3],
        marker: match[2]
    };
}

function splitTableRow(line) {
    let value = String(line).trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);
    const cells = [];
    let cell = '';
    let escaped = false;
    for (const character of value) {
        if (escaped) { cell += character; escaped = false; }
        else if (character === '\\') escaped = true;
        else if (character === '|') { cells.push(cell.trim()); cell = ''; }
        else cell += character;
    }
    if (escaped) cell += '\\';
    cells.push(cell.trim());
    return cells;
}

function isTableStart(lines, index) {
    if (index + 1 >= lines.length || !lines[index].includes('|') || !lines[index + 1].includes('|')) return false;
    const cells = splitTableRow(lines[index + 1]);
    return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

function isHorizontalRule(line) {
    const value = String(line).trim();
    return /^(?:\*\s*){3,}$/.test(value) || /^(?:-\s*){3,}$/.test(value) || /^(?:_\s*){3,}$/.test(value);
}

function isBlockStart(lines, index) {
    const line = lines[index] || '';
    return /^\s{0,3}#{1,6}\s+/.test(line)
        || /^\s{0,3}(```+|~~~+)/.test(line)
        || /^\s{0,3}>/.test(line)
        || isHorizontalRule(line)
        || Boolean(parseListMarker(line))
        || isTableStart(lines, index);
}

function parseList(lines, start, baseUrl) {
    const first = parseListMarker(lines[start]);
    const baseIndent = first.indent;
    const ordered = first.ordered;
    const tag = ordered ? 'ol' : 'ul';
    const items = [];
    let index = start;

    while (index < lines.length) {
        const marker = parseListMarker(lines[index]);
        if (!marker || marker.indent !== baseIndent || marker.ordered !== ordered) break;
        let itemLines = [marker.content];
        index++;

        while (index < lines.length) {
            const line = lines[index];
            const nextMarker = parseListMarker(line);
            if (nextMarker && nextMarker.indent <= baseIndent) break;
            if (!line.trim()) {
                const nextNonBlank = lines.slice(index + 1).find(value => value.trim());
                if (nextNonBlank === undefined) { index++; break; }
                const nextIndent = (nextNonBlank.match(/^\s*/)?.[0] || '').replace(/\t/g, '    ').length;
                if (nextIndent <= baseIndent) break;
                itemLines.push('');
                index++;
                continue;
            }
            const indent = (line.match(/^\s*/)?.[0] || '').replace(/\t/g, '    ').length;
            if (indent <= baseIndent) break;
            itemLines.push(line.slice(Math.min(line.length, baseIndent + 2)));
            index++;
        }

        const firstLine = itemLines[0] || '';
        const task = firstLine.match(/^\[([ xX])\]\s+(.*)$/);
        if (task) {
            itemLines[0] = task[2];
            const checked = task[1].toLowerCase() === 'x';
            items.push(`<li class="workspace-help-task"><input type="checkbox" disabled${checked ? ' checked' : ''} aria-label="${checked ? 'Completed' : 'Not completed'}">${renderBlocks(itemLines, baseUrl)}</li>`);
        } else {
            items.push(`<li>${renderBlocks(itemLines, baseUrl)}</li>`);
        }
    }
    return { html: `<${tag}>${items.join('')}</${tag}>`, next: index };
}

function renderBlocks(lines, baseUrl) {
    let html = '';
    let index = 0;

    while (index < lines.length) {
        const line = lines[index];
        if (!line.trim()) { index++; continue; }

        const fence = line.match(/^\s{0,3}(```+|~~~+)\s*([\w.+-]*)\s*$/);
        if (fence) {
            const delimiter = fence[1];
            const codeLines = [];
            index++;
            while (index < lines.length && !new RegExp(`^\\s{0,3}${delimiter[0]}{${delimiter.length},}\\s*$`).test(lines[index])) {
                codeLines.push(lines[index]);
                index++;
            }
            if (index < lines.length) index++;
            const language = fence[2] ? ` class="language-${escapeHtml(fence[2])}"` : '';
            html += `<pre><code${language}>${escapeHtml(codeLines.join('\n'))}</code></pre>`;
            continue;
        }

        const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
        if (heading) {
            const level = heading[1].length;
            html += `<h${level}>${renderInline(heading[2], baseUrl)}</h${level}>`;
            index++;
            continue;
        }

        if (isHorizontalRule(line)) {
            html += '<hr>';
            index++;
            continue;
        }

        if (/^\s{0,3}>/.test(line)) {
            const quoteLines = [];
            while (index < lines.length && /^\s{0,3}>/.test(lines[index])) {
                quoteLines.push(lines[index].replace(/^\s{0,3}> ?/, ''));
                index++;
            }
            html += `<blockquote>${renderBlocks(quoteLines, baseUrl)}</blockquote>`;
            continue;
        }

        if (isTableStart(lines, index)) {
            const headers = splitTableRow(lines[index]);
            const alignments = splitTableRow(lines[index + 1]).map(value => value.startsWith(':') && value.endsWith(':') ? 'center' : value.endsWith(':') ? 'right' : value.startsWith(':') ? 'left' : '');
            index += 2;
            const rows = [];
            while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
                rows.push(splitTableRow(lines[index]));
                index++;
            }
            const headerHtml = headers.map((cell, cellIndex) => {
                const align = alignments[cellIndex] ? ` style="text-align:${alignments[cellIndex]}"` : '';
                return `<th scope="col"${align}>${renderInline(cell, baseUrl)}</th>`;
            }).join('');
            const bodyHtml = rows.map(row => `<tr>${headers.map((_, cellIndex) => {
                const align = alignments[cellIndex] ? ` style="text-align:${alignments[cellIndex]}"` : '';
                return `<td${align}>${renderInline(row[cellIndex] || '', baseUrl)}</td>`;
            }).join('')}</tr>`).join('');
            html += `<div class="workspace-help-table-wrap"><table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`;
            continue;
        }

        if (parseListMarker(line)) {
            const list = parseList(lines, index, baseUrl);
            html += list.html;
            index = list.next;
            continue;
        }

        const paragraph = [line.trim()];
        index++;
        while (index < lines.length && lines[index].trim() && !isBlockStart(lines, index)) {
            paragraph.push(lines[index].trim());
            index++;
        }
        html += `<p>${renderInline(paragraph.join(' '), baseUrl)}</p>`;
    }

    return html;
}

export function renderMarkdown(markdown, baseUrl) {
    return renderBlocks(String(markdown || '').replace(/\r\n?/g, '\n').split('\n'), baseUrl);
}
