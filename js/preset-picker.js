import { ARPEGGIO_PATTERNS, VOICING_PRESETS } from './music-tool-presets.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BLACK_KEY_PC = new Set([1, 3, 6, 8, 10]);
const CATALOGS = {
    arpeggio: {
        selectId: 'arp-pattern',
        items: ARPEGGIO_PATTERNS,
        title: 'Arpeggiator Pattern'
    },
    voicing: {
        selectId: 'voicing-preset',
        items: VOICING_PRESETS,
        title: 'Chord Voicing Preset'
    }
};

function svgElement(name, attributes = {}, text = null) {
    const element = document.createElementNS(SVG_NS, name);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
    if (text !== null) element.textContent = String(text);
    return element;
}

/** Render the compact piano-key rail shared by both preset previews. */
function renderPianoRail(svg, width, height, minSemi, maxSemi, highlightSet = null) {
    const pad = 3;
    const total = maxSemi - minSemi + 1;
    const rowHeight = (height - pad * 2) / total;
    const railWidth = 9;
    const rollX = railWidth + 3;
    const semiToTop = semi => pad + (maxSemi - semi) * rowHeight;
    const semiToCenter = semi => semiToTop(semi) + rowHeight / 2;

    svg.appendChild(svgElement('rect', {
        x: 1, y: pad, width: railWidth, height: height - pad * 2,
        rx: 1, fill: '#272b2e'
    }));

    // C-octave guides and the small orange C markers on the key rail.
    for (let semi = minSemi; semi <= maxSemi; semi++) {
        const pitchClass = ((semi % 12) + 12) % 12;
        const yTop = semiToTop(semi);
        const yBottom = yTop + rowHeight;
        if (pitchClass === 0) {
            svg.appendChild(svgElement('line', {
                x1: rollX, y1: yBottom.toFixed(2), x2: width - 2, y2: yBottom.toFixed(2),
                stroke: 'rgba(255,255,255,0.08)', 'stroke-width': 0.7
            }));
            svg.appendChild(svgElement('rect', {
                x: 1, y: yTop.toFixed(2), width: 2.2,
                height: Math.max(1.4, rowHeight).toFixed(2), fill: '#ff6600', opacity: 0.75
            }));
        }
        if (pitchClass === 4 || pitchClass === 11) {
            svg.appendChild(svgElement('line', {
                x1: 1, y1: yTop.toFixed(2), x2: 1 + railWidth, y2: yTop.toFixed(2),
                stroke: '#161819', 'stroke-width': 0.6
            }));
        }
    }

    // Black keys are layered above the white-key rail.
    for (let semi = minSemi; semi <= maxSemi; semi++) {
        const pitchClass = ((semi % 12) + 12) % 12;
        if (!BLACK_KEY_PC.has(pitchClass)) continue;
        svg.appendChild(svgElement('rect', {
            x: 1, y: semiToTop(semi).toFixed(2), width: 5.4,
            height: Math.max(1.1, rowHeight).toFixed(2), fill: '#121415'
        }));
    }

    // Chord tones are highlighted directly on the miniature keyboard.
    if (highlightSet) {
        highlightSet.forEach(semi => {
            if (semi < minSemi || semi > maxSemi) return;
            const pitchClass = ((semi % 12) + 12) % 12;
            const keyWidth = BLACK_KEY_PC.has(pitchClass) ? 5.4 : railWidth;
            svg.appendChild(svgElement('rect', {
                x: 1, y: semiToTop(semi).toFixed(2), width: keyWidth,
                height: Math.max(1.5, rowHeight).toFixed(2),
                fill: pitchClass === 0 ? '#ff6600' : '#dfe4e8'
            }));
        });
    }

    return { rowHeight, rollX, semiToCenter };
}

function makePreviewSvg() {
    const svg = svgElement('svg', {
        viewBox: '0 0 104 76',
        preserveAspectRatio: 'xMidYMid meet',
        'aria-hidden': 'true'
    });
    svg.style.width = '100%';
    svg.style.height = '100%';
    svg.style.display = 'block';
    return svg;
}

function renderArpeggioPreview(item) {
    const width = 104;
    const height = 76;
    const svg = makePreviewSvg();
    const { rowHeight, rollX, semiToCenter } = renderPianoRail(svg, width, height, 0, 24);
    const steps = Array.isArray(item.previewSteps) && item.previewSteps.length
        ? item.previewSteps
        : [0, 4, 7, 12];
    const count = steps.length;
    const plotX = rollX + 2;
    const plotWidth = width - plotX - 3;
    const gap = count >= 7 ? 2 : 2.8;
    const stepWidth = (plotWidth - gap * (count - 1)) / count;
    const barHeight = Math.max(2.3, rowHeight * 0.9);

    // Very faint column guides preserve the step rhythm without competing with notes.
    for (let index = 0; index < count; index++) {
        const x = plotX + index * (stepWidth + gap);
        svg.appendChild(svgElement('rect', {
            x: x.toFixed(2), y: 3, width: stepWidth.toFixed(2), height: height - 6,
            fill: 'rgba(255,255,255,0.018)'
        }));
    }

    const isRandom = Boolean(item.isRandom || item.dashed);
    steps.forEach((step, index) => {
        const semitones = Array.isArray(step) ? step : [step];
        const x = plotX + index * (stepWidth + gap);
        semitones.forEach(semiValue => {
            const semi = Number(semiValue);
            if (!Number.isFinite(semi) || semi < 0 || semi > 24) return;
            const isRoot = ((semi % 12) + 12) % 12 === 0;
            svg.appendChild(svgElement('rect', {
                x: x.toFixed(2),
                y: (semiToCenter(semi) - barHeight / 2).toFixed(2),
                width: stepWidth.toFixed(2),
                height: barHeight.toFixed(2),
                rx: 0.8,
                fill: isRoot ? '#ff6600' : '#cfd5da',
                opacity: isRandom ? (index % 2 === 0 ? 0.95 : 0.68) : 1
            }));
        });
    });
    return svg;
}

function renderVoicingPreview(item) {
    const width = 104;
    const height = 76;
    const svg = makePreviewSvg();
    const activeKeys = item.isCustom ? null : new Set(item.notes || []);
    const { rollX, semiToCenter } = renderPianoRail(svg, width, height, -9, 36, activeKeys);
    const barX = rollX + 4;
    const barWidth = item.drop ? width - barX - 16 : width - barX - 6;
    const barHeight = 2.4;

    if (item.isCustom) {
        [0, 4, 7].forEach(semi => {
            svg.appendChild(svgElement('rect', {
                x: barX,
                y: (semiToCenter(semi) - barHeight / 2).toFixed(2),
                width: barWidth - 14,
                height: barHeight,
                rx: 0.8,
                fill: 'none',
                stroke: 'rgba(255,255,255,0.35)',
                'stroke-width': 0.9,
                'stroke-dasharray': '3 2'
            }));
        });
        svg.appendChild(svgElement('text', {
            x: width - 10,
            y: (semiToCenter(7) + 2.5).toFixed(1),
            fill: 'rgba(255,255,255,0.5)',
            'font-size': 11,
            'font-weight': 700,
            'text-anchor': 'middle'
        }, '?'));
        return svg;
    }

    (item.ghost || []).forEach(semi => {
        svg.appendChild(svgElement('rect', {
            x: barX,
            y: (semiToCenter(semi) - barHeight / 2).toFixed(2),
            width: barWidth,
            height: barHeight,
            rx: 0.8,
            fill: 'none',
            stroke: 'rgba(255,255,255,0.24)',
            'stroke-width': 0.9,
            'stroke-dasharray': '2.5 2'
        }));
    });

    if (Array.isArray(item.drop) && item.drop.length >= 2) {
        const [fromSemi, toSemi] = item.drop;
        const arrowX = width - 8;
        const fromY = semiToCenter(fromSemi);
        const toY = semiToCenter(toSemi);
        svg.appendChild(svgElement('path', {
            d: `M ${arrowX - 3} ${fromY.toFixed(1)} H ${arrowX} V ${(toY - 2.5).toFixed(1)}`,
            fill: 'none', stroke: 'rgba(255,102,0,0.65)', 'stroke-width': 1
        }));
        svg.appendChild(svgElement('polygon', {
            points: `${arrowX - 2.2},${(toY - 2.5).toFixed(1)} ${arrowX + 2.2},${(toY - 2.5).toFixed(1)} ${arrowX},${(toY + 0.8).toFixed(1)}`,
            fill: '#ff6600'
        }));
    }

    (item.notes || []).forEach(semi => {
        const isRoot = ((semi % 12) + 12) % 12 === 0;
        svg.appendChild(svgElement('rect', {
            x: barX,
            y: (semiToCenter(semi) - barHeight / 2).toFixed(2),
            width: barWidth,
            height: barHeight,
            rx: 0.8,
            fill: isRoot ? '#ff6600' : '#d6dce0'
        }));
    });
    return svg;
}

function createPickerOverlay() {
    const overlay = document.createElement('div');
    overlay.className = 'preset-picker-overlay';
    overlay.id = 'generator-preset-picker-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = `
        <div class="preset-picker-popover" id="generator-preset-picker-popover" role="listbox" tabindex="-1" aria-label="Select preset">
            <div class="preset-picker-header">
                <span class="preset-picker-title" id="generator-preset-picker-title">Arpeggiator Pattern</span>
                <span class="preset-picker-note" id="generator-preset-picker-note"></span>
                <button type="button" class="preset-picker-close" id="generator-preset-picker-close" aria-label="Close">×</button>
            </div>
            <div class="preset-picker-scroll" id="generator-preset-picker-scroll"></div>
        </div>`;
    document.body.appendChild(overlay);
    return overlay;
}

function appendKeyLegend(container, label, tone = false) {
    const swatch = document.createElement('span');
    swatch.className = `key-swatch${tone ? ' tone' : ''}`;
    const marker = document.createElement('i');
    marker.setAttribute('aria-hidden', 'true');
    swatch.append(marker, document.createTextNode(label));
    container.appendChild(swatch);
}

function renderHeaderNote(container, kind) {
    container.replaceChildren();
    if (kind === 'voicing') {
        appendKeyLegend(container, 'C Root');
        appendKeyLegend(container, 'Cmaj7 Tone', true);
        container.appendChild(document.createTextNode('Dashed: Drop/Omit'));
    } else {
        appendKeyLegend(container, 'C Root');
        appendKeyLegend(container, 'E / G', true);
        container.appendChild(document.createTextNode('C4–C6'));
    }
}

function groupCatalogItems(items) {
    const groups = new Map();
    items.forEach(item => {
        const title = item.section || 'Other';
        if (!groups.has(title)) groups.set(title, []);
        groups.get(title).push(item);
    });
    return [...groups.entries()].map(([title, entries]) => ({
        title,
        items: entries.slice().sort((a, b) => (a.pickerOrder ?? Number.MAX_SAFE_INTEGER) - (b.pickerOrder ?? Number.MAX_SAFE_INTEGER))
    }));
}

function positionPopover(trigger, popover, isMobile) {
    if (isMobile) {
        popover.style.left = '';
        popover.style.top = '';
        return;
    }
    const rect = trigger.getBoundingClientRect();
    const popRect = popover.getBoundingClientRect();
    const margin = 8;
    let left = rect.right - popRect.width;
    if (left < margin) left = rect.left;
    if (left + popRect.width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - popRect.width - margin);
    }
    let top = rect.bottom + 4;
    if (top + popRect.height > window.innerHeight - margin) {
        const above = rect.top - popRect.height - 4;
        top = above >= margin ? above : Math.max(margin, window.innerHeight - popRect.height - margin);
    }
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
}

function createPickerButton(kind, item, isSelected) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `preset-picker-item${isSelected ? ' selected' : ''}`;
    button.dataset.value = item.id;
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(isSelected));

    const preview = document.createElement('div');
    preview.className = 'preset-picker-preview';
    preview.appendChild(kind === 'voicing' ? renderVoicingPreview(item) : renderArpeggioPreview(item));

    const footer = document.createElement('div');
    footer.className = 'preset-picker-item-footer';
    const name = document.createElement('div');
    name.className = 'preset-picker-item-name';
    name.textContent = item.label;
    name.title = item.label;
    const meta = document.createElement('div');
    meta.className = 'preset-picker-item-meta';
    meta.textContent = item.meta || '';
    footer.append(name, meta);
    button.append(preview, footer);
    return button;
}

export function initPresetPickers({ onChange = null } = {}) {
    const configs = Object.entries(CATALOGS).map(([kind, config]) => ({ kind, ...config }));
    const selects = configs.map(config => document.getElementById(config.selectId)).filter(Boolean);
    if (!selects.length) return () => {};

    const overlay = createPickerOverlay();
    const popover = overlay.querySelector('.preset-picker-popover');
    const title = overlay.querySelector('#generator-preset-picker-title');
    const note = overlay.querySelector('#generator-preset-picker-note');
    const scroll = overlay.querySelector('#generator-preset-picker-scroll');
    const closeButton = overlay.querySelector('#generator-preset-picker-close');
    let active = null;

    const isMobile = () => window.matchMedia('(max-width: 560px)').matches;
    const close = (restoreFocus = false) => {
        if (!overlay.classList.contains('is-open')) return;
        const previous = active;
        overlay.classList.remove('is-open');
        overlay.setAttribute('aria-hidden', 'true');
        if (previous) previous.trigger.setAttribute('aria-expanded', 'false');
        active = null;
        if (restoreFocus) previous?.trigger.focus();
    };

    const selectItem = item => {
        if (!active) return;
        const { select } = active;
        if (select.value !== item.id) {
            select.value = item.id;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        active.trigger.querySelector('.preset-picker-trigger-label').textContent = item.label;
        active.trigger.setAttribute('aria-label', `${active.trigger.dataset.labelText}: ${item.label}`);
        close(true);
    };

    const open = (config, select, trigger) => {
        if (active?.trigger === trigger && overlay.classList.contains('is-open')) {
            close(false);
            return;
        }
        if (active) active.trigger.setAttribute('aria-expanded', 'false');
        active = { ...config, select, trigger };
        const selectedId = select.value;
        title.textContent = config.title;
        renderHeaderNote(note, config.kind);
        scroll.replaceChildren();

        let selectedButton = null;
        groupCatalogItems(config.items).forEach(section => {
            const sectionElement = document.createElement('section');
            sectionElement.className = 'preset-picker-section';

            const sectionLabel = document.createElement('div');
            sectionLabel.className = 'preset-picker-section-label';
            sectionLabel.textContent = section.title;

            const grid = document.createElement('div');
            grid.className = 'preset-picker-grid';
            section.items.forEach(item => {
                const selected = item.id === selectedId;
                const button = createPickerButton(config.kind, item, selected);
                button.addEventListener('click', () => selectItem(item));
                grid.appendChild(button);
                if (selected) selectedButton = button;
            });
            sectionElement.append(sectionLabel, grid);
            scroll.appendChild(sectionElement);
        });

        trigger.setAttribute('aria-expanded', 'true');
        overlay.classList.add('is-open');
        overlay.setAttribute('aria-hidden', 'false');
        positionPopover(trigger, popover, isMobile());
        (selectedButton || scroll.querySelector('.preset-picker-item'))?.focus({ preventScroll: true });
        selectedButton?.scrollIntoView({ block: 'nearest' });
    };

    configs.forEach(config => {
        const select = document.getElementById(config.selectId);
        if (!select) return;
        const currentValue = select.value;
        const fragment = document.createDocumentFragment();
        config.items.forEach(item => {
            const option = document.createElement('option');
            option.value = item.id;
            option.textContent = item.label;
            fragment.appendChild(option);
        });
        select.replaceChildren(fragment);
        select.value = config.items.some(item => item.id === currentValue)
            ? currentValue
            : (config.items[0]?.id || '');
        select.classList.add('preset-native-select');
        select.tabIndex = -1;
        select.setAttribute('aria-hidden', 'true');
        select.closest('.music-tool-row')?.classList.add('has-preset-picker');

        const label = select.labels?.[0] || select.closest('.music-tool-row')?.querySelector('.music-tool-label');
        if (label && !label.id) label.id = `${config.selectId}-label`;
        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'preset-picker-trigger';
        trigger.id = `${config.selectId}-picker-trigger`;
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        const labelText = label?.textContent?.trim() || (config.kind === 'voicing' ? 'Preset' : 'Pattern');
        trigger.setAttribute('aria-label', `${labelText}: ${config.items.find(item => item.id === select.value)?.label || ''}`);
        if (label) label.htmlFor = trigger.id;
        trigger.innerHTML = `
            <span class="preset-picker-trigger-label"></span>
            <svg class="preset-picker-icon" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="0.8" y="0.8" width="4.4" height="4.4" rx="0.4" fill="currentColor"/>
                <rect x="7.3" y="1.3" width="3.4" height="3.4" rx="0.3" fill="none" stroke="currentColor" stroke-width="1.1"/>
                <rect x="1.3" y="7.3" width="3.4" height="3.4" rx="0.3" fill="none" stroke="currentColor" stroke-width="1.1"/>
                <rect x="7.3" y="7.3" width="3.4" height="3.4" rx="0.3" fill="none" stroke="currentColor" stroke-width="1.1"/>
            </svg>`;
        trigger.querySelector('.preset-picker-trigger-label').textContent = config.items.find(item => item.id === select.value)?.label || '';
        trigger.dataset.labelText = labelText;
        select.insertAdjacentElement('afterend', trigger);
        trigger.addEventListener('click', event => {
            event.stopPropagation();
            open(config, select, trigger);
        });
        select.addEventListener('change', () => {
            const item = config.items.find(entry => entry.id === select.value);
            if (item) {
                trigger.querySelector('.preset-picker-trigger-label').textContent = item.label;
                trigger.setAttribute('aria-label', `${labelText}: ${item.label}`);
            }
            onChange?.();
        });
    });

    closeButton.addEventListener('click', () => close(true));
    overlay.addEventListener('pointerdown', event => {
        if (isMobile() && event.target === overlay) close(true);
    });
    popover.addEventListener('pointerdown', event => event.stopPropagation());
    document.addEventListener('pointerdown', event => {
        if (!overlay.classList.contains('is-open') || popover.contains(event.target) || active?.trigger.contains(event.target)) return;
        close(false);
    });
    document.addEventListener('keydown', event => {
        if (!overlay.classList.contains('is-open')) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            close(true);
            return;
        }
        const buttons = [...scroll.querySelectorAll('.preset-picker-item')];
        const index = buttons.indexOf(document.activeElement);
        if (index < 0) return;
        const columnCount = isMobile() ? 3 : 4;
        let next = -1;
        if (event.key === 'ArrowRight') next = Math.min(buttons.length - 1, index + 1);
        else if (event.key === 'ArrowLeft') next = Math.max(0, index - 1);
        else if (event.key === 'ArrowDown') next = Math.min(buttons.length - 1, index + columnCount);
        else if (event.key === 'ArrowUp') next = Math.max(0, index - columnCount);
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = buttons.length - 1;
        if (next >= 0) {
            event.preventDefault();
            buttons[next].focus();
            buttons[next].scrollIntoView({ block: 'nearest' });
        }
    });
    window.addEventListener('resize', () => {
        if (overlay.classList.contains('is-open') && active) {
            positionPopover(active.trigger, popover, isMobile());
        }
    });

    return () => {
        close(false);
        overlay.remove();
        selects.forEach(select => select.classList.remove('preset-native-select'));
    };
}
