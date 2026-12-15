import { openWorkspace, setWorkspaceContent, navigateWorkspaceItem } from './workspace.js';
import { renderMarkdown } from './markdown.js';

const HELP_URL = new URL('../HELP.md', import.meta.url);
let helpDocumentPromise = null;

function makeKey(category, title, index) {
    const normalized = `${category}-${title}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return normalized || `help-topic-${index + 1}`;
}

function parseHelpDocument(markdown) {
    const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
    const categories = [];
    let currentCategory = null;
    let currentArticle = null;
    let fenced = null;

    for (const line of lines) {
        const fence = line.match(/^\s{0,3}(```+|~~~+)/);
        if (fence) {
            if (!fenced) fenced = fence[1][0];
            else if (fence[1][0] === fenced) fenced = null;
            if (currentArticle) currentArticle.lines.push(line);
            continue;
        }

        if (!fenced) {
            const categoryHeading = line.match(/^\s{0,3}#\s+(.+?)\s*#*\s*$/);
            const articleHeading = line.match(/^\s{0,3}##\s+(.+?)\s*#*\s*$/);
            if (categoryHeading) {
                currentArticle = null;
                currentCategory = { title: categoryHeading[1].trim(), articles: [] };
                categories.push(currentCategory);
                continue;
            }
            if (articleHeading) {
                if (!currentCategory) throw new Error(`Article "${articleHeading[1]}" must be inside a # category.`);
                currentArticle = {
                    title: articleHeading[1].trim(),
                    category: currentCategory.title,
                    lines: []
                };
                currentCategory.articles.push(currentArticle);
                continue;
            }
        }

        if (currentArticle) currentArticle.lines.push(line);
    }

    let articleIndex = 0;
    const articles = [];
    const usedKeys = new Set();
    categories.forEach(category => {
        category.articles.forEach(article => {
            articleIndex++;
            let bodyLines = article.lines.slice();
            let subtitle = '';
            const firstContentIndex = bodyLines.findIndex(line => line.trim());
            if (firstContentIndex >= 0) {
                const subtitleMatch = bodyLines[firstContentIndex].trim().match(/^\*([^*]+)\*$/);
                if (subtitleMatch) {
                    subtitle = subtitleMatch[1].trim();
                    bodyLines.splice(firstContentIndex, 1);
                }
            }
            const bodyMarkdown = bodyLines.join('\n').trim();
            let key = makeKey(category.title, article.title, articleIndex);
            if (usedKeys.has(key)) key = `${key}-${articleIndex}`;
            while (usedKeys.has(key)) key = `${key}-${articleIndex}`;
            usedKeys.add(key);
            const item = {
                key,
                title: article.title,
                label: article.title,
                category: category.title,
                group: category.title,
                subtitle,
                bodyMarkdown,
                searchText: `${article.title} ${category.title} ${subtitle} ${bodyMarkdown}`,
                description: subtitle,
                icon: '›'
            };
            article.key = key;
            Object.assign(article, item);
            article.bodyMarkdown = bodyMarkdown;
            articles.push(article);
        });
        category.items = category.articles.map(article => ({
            key: article.key,
            label: article.title,
            icon: '›',
            description: article.subtitle,
            searchText: article.searchText,
            category: category.title,
            title: article.title,
            subtitle: article.subtitle,
            bodyMarkdown: article.bodyMarkdown
        }));
        delete category.articles;
        category.label = category.title;
    });

    if (!articles.length) throw new Error('HELP.md does not contain any ## articles.');
    return { categories, articles };
}

async function loadHelpDocument() {
    if (!helpDocumentPromise) {
        helpDocumentPromise = fetch(HELP_URL, { cache: 'no-cache' })
            .then(response => {
                if (!response.ok) throw new Error(`HELP.md could not be loaded (${response.status}).`);
                return response.text();
            })
            .then(parseHelpDocument)
            .catch(error => {
                helpDocumentPromise = null;
                throw error;
            });
    }
    return helpDocumentPromise;
}

function renderArticle(article, articles) {
    const currentIndex = articles.findIndex(item => item.key === article.key);
    const previous = articles[currentIndex - 1];
    const next = articles[currentIndex + 1];
    const body = renderMarkdown(article.bodyMarkdown, HELP_URL);
    const subtitle = article.subtitle
        ? `<p class="workspace-help-subtitle">${escapeHtml(article.subtitle)}</p>`
        : '';

    setWorkspaceContent(`
        <div class="workspace-content-inner workspace-help-article">
            <div class="workspace-help-category">${escapeHtml(article.category)}</div>
            <h2>${escapeHtml(article.title)}</h2>
            ${subtitle}
            <div class="workspace-help-markdown">${body}</div>
            <div class="workspace-help-toc">
                ${previous ? `<button class="workspace-help-card" data-help-nav="${escapeHtml(previous.key)}">← ${escapeHtml(previous.title)}<small>Previous topic</small></button>` : '<div></div>'}
                ${next ? `<button class="workspace-help-card" data-help-nav="${escapeHtml(next.key)}">${escapeHtml(next.title)} →<small>Next topic</small></button>` : '<div></div>'}
            </div>
        </div>
    `);
    document.querySelectorAll('[data-help-nav]').forEach(button => {
        button.addEventListener('click', () => navigateWorkspaceItem(button.dataset.helpNav, { clearSearch: true, focusNavigation: true }));
    });
}

function renderLoadError(error) {
    openWorkspace({
        title: 'Help Center',
        subtitle: 'QwertY MIDI Editor · Documentation',
        groups: [],
        initialKey: null,
        footerNote: 'Documentation could not be loaded.',
        footerActions: [{ label: 'Done', primary: true, onClick: () => document.getElementById('workspace-close')?.click() }]
    });
    setWorkspaceContent(`<div class="workspace-content-inner workspace-help-article"><div class="workspace-help-category">Documentation</div><h2>Help could not be loaded</h2><p>${escapeHtml(error?.message || 'An unexpected error occurred.')}</p><p>Check that <code>HELP.md</code> is present in the application root and that it can be fetched by the browser.</p></div>`);
}

export async function openHelp() {
    try {
        const documentData = await loadHelpDocument();
        const groups = documentData.categories.map(category => ({ label: category.title, items: category.items }));
        const initialKey = documentData.articles[0]?.key;
        openWorkspace({
            title: 'Help Center',
            subtitle: 'QwertY MIDI Editor · Documentation',
            groups,
            initialKey,
            onSelect: article => renderArticle(article, documentData.articles),
            footerNote: 'Documentation is generated from HELP.md.',
            footerActions: [{ label: 'Done', primary: true, onClick: () => document.getElementById('workspace-close')?.click() }]
        });
    } catch (error) {
        console.error('Help documentation could not be loaded.', error);
        renderLoadError(error);
    }
}

export function initHelp() {
    document.getElementById('menu-help')?.addEventListener('click', event => {
        event.preventDefault();
        openHelp();
    });
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
}
