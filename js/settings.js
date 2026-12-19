import { DEFAULT_PREFERENCES, getPreferences, applyPreferences, sanitizePreferenceValues } from './preferences.js';
import { openWorkspace, setWorkspaceContent, closeWorkspace } from './workspace.js';

let draftPreferences = null;

const GROUPS = [
    { label: 'Editing', items: [
        { key: 'editor', label: 'Editor', icon: '⌁', description: 'Note defaults, snap and controller tools', searchText: 'Velocity default value, note duration, snap resolution, controller view mode' }
    ]},
    { label: 'Playback', items: [
        { key: 'playback', label: 'Playback', icon: '▶', description: 'Playback speed, metronome level and recording count-in', searchText: 'rate speed tempo playback rate metronome click volume count-in' }
    ]},
    { label: 'Interface', items: [
        { key: 'interface', label: 'Interface', icon: '▣', description: 'Controller lane and mobile controls', searchText: 'lane height collapse expand panel floating mobile touch controls' }
    ]}
];

function settingRow(label, description, control) {
    return `<div class="workspace-setting"><div><div class="workspace-setting-label">${label}</div><div class="workspace-setting-description">${description}</div></div><div>${control}</div></div>`;
}
function section(title, rows) {
    return `<section class="workspace-section"><div class="workspace-section-title">${title}</div>${rows}</section>`;
}

function renderEditor(prefs) {
    const snapOptions = [[384,'Bar'],[96,'Beat'],[48,'1/2 Beat'],[24,'Step'],[12,'1/2 Step'],[6,'1/4 Step'],[4,'1/6 Step'],[0,'None']]
        .map(([value,label]) => `<option value="${value}" ${prefs.snap === value ? 'selected' : ''}>${label}</option>`).join('');
    return `<div class="workspace-content-inner"><h1 class="workspace-page-title">Editor</h1><p class="workspace-page-subtitle">Configure the default behavior used when creating and editing notes.</p>
        ${section('NOTE CREATION',
            settingRow('Default Velocity', 'Velocity assigned to newly created notes.', `<div><input class="workspace-control" data-pref="defaultVelocity" type="range" min="1" max="127" value="${prefs.defaultVelocity}"><div class="workspace-inline-value" data-value-for="defaultVelocity">${prefs.defaultVelocity}</div></div>`) +
            settingRow('Default Note Length', 'Length used when a new note is created, in ticks.', `<div><input class="workspace-control" data-pref="defaultNoteDuration" type="number" min="1" max="1536" step="1" value="${prefs.defaultNoteDuration}"></div>`))}
        ${section('EDITING BEHAVIOR',
            settingRow('Default Snap', 'Grid resolution selected when the editor starts.', `<select class="workspace-control" data-pref="snap">${snapOptions}</select>`) +
            settingRow('Initial Controller View', 'Controller lane mode selected at startup.', `<select class="workspace-control" data-pref="controllerMode"><option value="velocity" ${prefs.controllerMode==='velocity'?'selected':''}>Velocity</option><option value="pan" ${prefs.controllerMode==='pan'?'selected':''}>Pan / CC10</option><option value="pitchBend" ${prefs.controllerMode==='pitchBend'?'selected':''}>Pitch Bend</option></select>`))}
    </div>`;
}

function renderPlayback(prefs) {
    return `<div class="workspace-content-inner"><h1 class="workspace-page-title">Playback</h1><p class="workspace-page-subtitle">Set the default playback behavior. These preferences do not alter a project's note or automation data.</p>
        ${section('TRANSPORT',
            settingRow('Default Playback Rate', 'Initial playback speed. The range is 0.25× to 2.00×.', `<div><input class="workspace-control" data-pref="playbackRate" type="range" min="0.25" max="2" step="0.05" value="${prefs.playbackRate}"><div class="workspace-inline-value" data-value-for="playbackRate">${prefs.playbackRate.toFixed(2)}×</div></div>`) +
            settingRow('Metronome Volume', 'Set the click level independently of the master volume.', `<div><input class="workspace-control" data-pref="metronomeVolume" type="range" min="0" max="100" step="1" value="${prefs.metronomeVolume}"><div class="workspace-inline-value" data-value-for="metronomeVolume">${prefs.metronomeVolume}%</div></div>`) +
            settingRow('Recording Count-in', 'Play a four-beat count-in before recording starts. Independent of playback metronome state.', `<select class="workspace-control" data-pref="countInEnabled"><option value="false" ${!prefs.countInEnabled?'selected':''}>Off</option><option value="true" ${prefs.countInEnabled?'selected':''}>On</option></select>`))}
        <div class="workspace-help-callout">Playback rate is an application preference. BPM remains project data and is saved with the project. The toolbar controls the playback metronome; recording count-in is an independent preference.</div>
    </div>`;
}

function renderInterface(prefs) {
    return `<div class="workspace-content-inner"><h1 class="workspace-page-title">Interface</h1><p class="workspace-page-subtitle">Control the initial layout and the visibility of editing assistance.</p>
        ${section('CONTROLLER LANE',
            settingRow('Show at Startup', 'Open the controller lane when the editor starts.', `<select class="workspace-control" data-pref="controllerLaneOpen"><option value="true" ${prefs.controllerLaneOpen?'selected':''}>Open</option><option value="false" ${!prefs.controllerLaneOpen?'selected':''}>Collapsed</option></select>`) +
            settingRow('Default Height', 'Initial controller lane height. You can also resize it directly in the editor.', `<div><input class="workspace-control" data-pref="controllerLaneHeight" type="range" min="80" max="420" step="2" value="${prefs.controllerLaneHeight}"><div class="workspace-inline-value" data-value-for="controllerLaneHeight">${prefs.controllerLaneHeight}px</div></div>`))}
        ${section('MOBILE EDITING',
            settingRow('Floating Tool Panel', 'Choose whether the mobile editing panel starts expanded or compact.', `<select class="workspace-control" data-pref="mobilePanelExpanded"><option value="false" ${!prefs.mobilePanelExpanded?'selected':''}>Compact</option><option value="true" ${prefs.mobilePanelExpanded?'selected':''}>Expanded</option></select>`))}
        <div class="workspace-help-callout">The floating tool panel remains available on touch devices. Compact mode keeps the primary actions visible and places additional actions behind the expand control.</div>
    </div>`;
}

function renderCategory(item) {
    if (!draftPreferences) draftPreferences = getPreferences();
    const prefs = { ...draftPreferences };
    const renderers = { editor: renderEditor, playback: renderPlayback, interface: renderInterface };
    setWorkspaceContent(renderers[item.key](prefs));
    document.querySelectorAll('[data-pref]').forEach(control => {
        if (control.type === 'range') {
            control.addEventListener('input', () => handlePreferenceControl(control));
        } else {
            control.addEventListener('change', () => {
                handlePreferenceControl(control);
                // Reflect sanitized values back into the form (for example after an empty number field).
                const key = control.dataset.pref;
                const value = draftPreferences[key];
                if (value !== undefined) control.value = String(value);
            });
        }
    });
}

function handlePreferenceControl(control) {
    const key = control.dataset.pref;
    let value = control.value;
    if (['defaultVelocity', 'defaultNoteDuration', 'controllerLaneHeight', 'snap', 'metronomeVolume'].includes(key)) value = Number(value);
    if (['controllerLaneOpen', 'mobilePanelExpanded', 'countInEnabled'].includes(key)) value = value === 'true';
    if (key === 'playbackRate') value = Number(value);

    draftPreferences = sanitizePreferenceValues({ ...draftPreferences, [key]: value });
    if (control.type !== 'range') control.value = String(draftPreferences[key]);
    const normalizedValue = draftPreferences[key];
    const valueDisplay = document.querySelector(`[data-value-for="${key}"]`);
    if (valueDisplay) valueDisplay.textContent = key === 'playbackRate'
        ? `${Number(normalizedValue).toFixed(2)}×`
        : key === 'controllerLaneHeight' ? `${normalizedValue}px`
            : key === 'metronomeVolume' ? `${normalizedValue}%` : String(normalizedValue);
}

function applyDraftPreferences() {
    if (!draftPreferences) return;
    if (applyPreferences(draftPreferences)) draftPreferences = getPreferences();
}

function renderActiveCategory() {
    const key = document.querySelector('.workspace-nav-item.active')?.dataset.workspaceKey || 'editor';
    const item = GROUPS.flatMap(group => group.items).find(entry => entry.key === key) || GROUPS[0].items[0];
    renderCategory(item);
}

export function openSettings() {
    draftPreferences = getPreferences();
    openWorkspace({
        title: 'Settings', subtitle: 'QwertY MIDI Editor · Preferences', groups: GROUPS,
        initialKey: 'editor', onSelect: renderCategory, mode: 'settings',
        footerLeftActions: [
            { label: 'Reset to Defaults', onClick: () => {
                if (!window.confirm('Restore all application preferences to their defaults?')) return;
                draftPreferences = sanitizePreferenceValues(DEFAULT_PREFERENCES);
                renderActiveCategory();
            }}
        ],
        footerActions: [
            { label: 'Cancel', onClick: closeWorkspace },
            { label: 'Apply', onClick: applyDraftPreferences },
            { label: 'OK', primary: true, onClick: () => {
                applyDraftPreferences();
                closeWorkspace();
            }}
        ]
    });
}

export function initSettings() {
    document.getElementById('menu-settings')?.addEventListener('click', event => { event.preventDefault(); openSettings(); });
}
