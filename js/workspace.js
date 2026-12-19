let activeWorkspace = null;
let previousFocus = null;

const modal = () => document.getElementById('workspace-modal');
const sidebar = () => document.getElementById('workspace-sidebar');
const content = () => document.getElementById('workspace-content');

function renderFooterActions(container, actions = []) {
    if (!container) return;
    container.replaceChildren();
    actions.forEach(action => {
        const button = document.createElement('button');
        button.className = `workspace-action${action.primary ? ' primary' : ''}`;
        button.type = 'button';
        button.textContent = action.label;
        if (action.id) button.id = action.id;
        if (action.disabled) button.disabled = true;
        button.addEventListener('click', event => action.onClick?.(event));
        container.appendChild(button);
    });
}

export function openWorkspace({
    title, subtitle, groups, initialKey, onSelect,
    mode = 'default', footerLeftActions = [], footerActions = []
}) {
    const root = modal();
    if (!root) return;
    previousFocus = document.activeElement;
    activeWorkspace = { groups, selected: initialKey, onSelect, mode };
    root.dataset.mode = mode;
    document.getElementById('workspace-title').textContent = title;
    document.getElementById('workspace-subtitle').textContent = subtitle || 'QwertY MIDI Editor';
    renderFooterActions(root.querySelector('.workspace-footer-left'), footerLeftActions);
    renderFooterActions(document.getElementById('workspace-footer-actions'), footerActions);
    renderWorkspaceNavigation('');
    root.classList.add('show');
    document.body.classList.add('workspace-open');
    document.getElementById('workspace-close')?.focus();
    selectWorkspaceItem(initialKey);
}

function renderWorkspaceNavigation(query) {
    if (!activeWorkspace) return;
    const nav = sidebar();
    const focusedElement = document.activeElement;
    const searchWasFocused = focusedElement?.classList?.contains('workspace-search');
    const navWasFocused = focusedElement?.classList?.contains('workspace-nav-item');
    const selectionStart = searchWasFocused ? focusedElement.selectionStart : null;
    const selectionEnd = searchWasFocused ? focusedElement.selectionEnd : null;
    const previousScrollTop = nav.scrollTop;
    nav.replaceChildren();
    const search = document.createElement('input');
    search.className = 'workspace-search';
    search.type = 'search';
    search.placeholder = activeWorkspace.groups.some(group => group.items.some(item => item.description)) ? 'Search settings or topics…' : 'Search…';
    search.value = query;
    search.setAttribute('aria-label', 'Search workspace');
    search.addEventListener('input', () => renderWorkspaceNavigation(search.value));
    nav.appendChild(search);

    const normalized = query.trim().toLowerCase();
    let visibleCount = 0;
    activeWorkspace.groups.forEach(group => {
        const matching = group.items.filter(item => !normalized || `${item.label} ${item.description || ''} ${(item.searchText || '').replace(/<[^>]*>/g, ' ')} ${group.label}`.toLowerCase().includes(normalized));
        if (!matching.length) return;
        const heading = document.createElement('div');
        heading.className = 'workspace-nav-group';
        heading.textContent = group.label;
        nav.appendChild(heading);
        matching.forEach(item => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `workspace-nav-item${activeWorkspace.selected === item.key ? ' active' : ''}`;
            button.dataset.workspaceKey = item.key;
            button.innerHTML = `<span class="workspace-nav-icon" aria-hidden="true">${item.icon || '›'}</span><span>${escapeHtml(item.label)}</span>`;
            button.addEventListener('click', () => selectWorkspaceItem(item.key));
            nav.appendChild(button);
            visibleCount++;
        });
    });
    if (!visibleCount) {
        const empty = document.createElement('div');
        empty.className = 'workspace-empty';
        empty.textContent = 'No matching sections.';
        nav.appendChild(empty);
    }
    // Preserve keyboard focus, text selection and navigation scroll across category/search updates.
    nav.scrollTop = previousScrollTop;
    if (searchWasFocused) {
        search.focus({ preventScroll: true });
        try { search.setSelectionRange(selectionStart ?? search.value.length, selectionEnd ?? search.value.length); } catch {}
    } else if (navWasFocused) {
        nav.querySelector(`.workspace-nav-item[data-workspace-key="${CSS.escape(activeWorkspace.selected)}"]`)?.focus({ preventScroll: true });
    }
}

function selectWorkspaceItem(key) {
    if (!activeWorkspace) return;
    const item = activeWorkspace.groups.flatMap(group => group.items).find(entry => entry.key === key);
    if (!item) return;
    activeWorkspace.selected = key;
    renderWorkspaceNavigation(document.querySelector('.workspace-search')?.value || '');
    activeWorkspace.onSelect?.(item);
}

export function navigateWorkspaceItem(key, { clearSearch = false, focusNavigation = false } = {}) {
    const search = sidebar()?.querySelector('.workspace-search');
    if (clearSearch && search) search.value = '';
    selectWorkspaceItem(key);
    if (focusNavigation) sidebar()?.querySelector(`.workspace-nav-item[data-workspace-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

export function setWorkspaceContent(html) {
    content().innerHTML = html;
    content().scrollTop = 0;
}

export function closeWorkspace() {
    const root = modal();
    if (!root) return;
    root.classList.remove('show');
    delete root.dataset.mode;
    document.body.classList.remove('workspace-open');
    activeWorkspace = null;
    previousFocus?.focus?.();
}

export function initWorkspaceShell() {
    document.getElementById('workspace-close')?.addEventListener('click', closeWorkspace);
    modal()?.addEventListener('pointerdown', event => {
        if (event.target === modal()) closeWorkspace();
    });
    window.addEventListener('keydown', event => {
        if (!modal()?.classList.contains('show')) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeWorkspace();
            return;
        }
        if (event.key === 'Tab') {
            const root = modal();
            const focusable = [...root.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
                .filter(element => element.getClientRects().length > 0);
            if (!focusable.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
                event.preventDefault(); last.focus();
            } else if (!event.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
                event.preventDefault(); first.focus();
            }
        }
    });
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}
