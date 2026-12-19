import { STATE, clearSelection, addTrack, duplicateTracks, createLinkedTracks, deleteTracks, separateHarmonies, mergeTracks, TRACK_COLORS_PALETTE, loadParsedMIDI, getMaxTick, initHistory, performUndo, performRedo, saveHistory, getSelectedNotes, deleteSelectedNotes, getTrackMidiChannel, getMelodicTrackCount, MIDI_MELODIC_CHANNELS, setTrackMidiChannel } from './state.js';
import { initRenderer, renderAll, startLerpAnimation } from './renderer.js';
import { initEvents, shiftPitch } from './events.js';
import { updateReferenceVolume, loadReferenceAudio, updateMasterVolume, updateMetronomeVolume, syncMetronomePlaybackEnabled, stopAllSounds, stopTrackSounds, startScheduler, playReferenceAudio, stopReferenceAudio, evaluateMuteSolo, updateReferencePlaybackParams } from './audio-engine.js';
import { exportToMIDI, parseMIDI } from './midi-io.js';
import { copyNotes, cutNotes, pasteNotes } from './clipboard.js';
import { rewindToStart } from './playback.js';
import { startAnalysis, updateOffscreenCanvas } from './audio-analyzer.js';
import { initControllerEvents, setupControllerUI, refreshControllerUI } from './controller.js';
import { loadPreferences, getPreferences, updatePreference } from './preferences.js';
import { initWorkspaceShell } from './workspace.js';
import { initSettings } from './settings.js';
import { initHelp } from './help.js';
import { initProjectIO, initUnsavedProtection, isProjectDirty } from './project-io.js';
import { initAutosave } from './autosave.js';
import { initKeyboardRecording } from './keyboard-recording.js';
import { initQuantize, openQuantizeModal } from './quantize.js';
import { initMusicTools } from './music-tools.js';

let editingTrackId = null; 
let editingColorTrackId = null;
let pendingMidiData = null; 
let openMusicTools = () => showToast('Music generation tools are not ready.');

let initialSynthSettings = null; 
const isMobile = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;

const ICON_FOLDER = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:12px;height:12px;margin-right:4px;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;
const ICON_SETTINGS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:18px;height:18px;"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`;
const ICON_MENU = `<svg viewBox="0 0 24 24" fill="currentColor" style="width:18px;height:18px;"><circle cx="12" cy="5" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="12" cy="19" r="2"></circle></svg>`;
const ICON_DRAG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;"><line x1="4" y1="9" x2="20" y2="9"></line><line x1="4" y1="15" x2="20" y2="15"></line></svg>`;

function updateVolumeSliderProgress(slider) {
    if (!slider) return;
    const min = Number(slider.min || 0);
    const max = Number(slider.max || 100);
    const value = Number(slider.value || 0);
    const progress = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
    slider.style.setProperty('--range-progress', `${progress}%`);
}

document.addEventListener('DOMContentLoaded', () => {
    const preferences = loadPreferences();
    STATE.snap = preferences.snap;
    STATE.lastDuration = preferences.defaultNoteDuration;
    STATE.controllerMode = preferences.controllerMode;
    STATE.playbackRate = preferences.playbackRate;
    initHistory();

    const gridCvs = document.getElementById('grid-canvas');
    const keyCvs = document.getElementById('keyboard-canvas');
    const timeCvs = document.getElementById('timeline-canvas');
    const controllerCvs = document.getElementById('controller-canvas');
    const controllerRangeCvs = document.getElementById('controller-range-canvas');
    const controllerRulerCvs = document.getElementById('controller-value-ruler');

    initRenderer(gridCvs, keyCvs, timeCvs, controllerCvs, controllerRangeCvs, controllerRulerCvs);
    initEvents(gridCvs);
    initKeyboardRecording({ renderAll, showToast });
    initQuantize();
    initControllerEvents(controllerCvs, controllerRangeCvs);

    const handleViewportResize = () => { resizeCanvas(); updateMobilePanel(); };
    window.addEventListener('resize', handleViewportResize, { passive: true });
    window.addEventListener('orientationchange', handleViewportResize, { passive: true });
    window.visualViewport?.addEventListener('resize', handleViewportResize, { passive: true });
    document.getElementById('track-panel-container').addEventListener('transitionend', resizeCanvas);
    
    document.addEventListener('click', (e) => {
        const menu = document.getElementById('track-context-menu');
        if (menu.classList.contains('show') && !e.target.closest('.tc-btn.menu-btn')) {
            menu.classList.remove('show');
        }
    });

    const resizer = document.getElementById('panel-resizer');
    const panelContainer = document.getElementById('track-panel-container');
    let isResizing = false;

    const startResize = (e) => {
        isResizing = true;
        panelContainer.classList.add('no-transition'); 
        document.body.style.cursor = 'col-resize';
        e.preventDefault();
    };
    const doResize = (clientX) => {
        if (!isResizing) return;
        let newWidth = clientX;
        if (newWidth < 150) newWidth = 150;
        if (newWidth > 500) newWidth = 500;
        panelContainer.style.width = `${newWidth}px`;
        resizeCanvas();
    };
    const stopResize = () => {
        if (isResizing) {
            isResizing = false;
            panelContainer.classList.remove('no-transition'); 
            document.body.style.cursor = 'default';
        }
    };

    resizer.addEventListener('mousedown', startResize);
    resizer.addEventListener('touchstart', (e) => startResize(e.touches[0]), {passive: false});
    
    window.addEventListener('mousemove', (e) => doResize(e.clientX));
    window.addEventListener('touchmove', (e) => { if(isResizing) doResize(e.touches[0].clientX); }, {passive: true});
    
    window.addEventListener('mouseup', stopResize);
    window.addEventListener('touchend', stopResize);

    resizeCanvas();
    const prefsForUI = getPreferences();
    document.getElementById('snap-select').value = prefsForUI.snap;
    document.getElementById('rate-input').value = prefsForUI.playbackRate;
    setupTopMenuBar(); 
    setupToolbar();
    setupScrollbars(); 
    setupRefTrackPanel(); 
    setupTrackPanel();
    setupSynthModal();
    openMusicTools = initMusicTools({ setupTrackPanel, showToast });
    setupRefSettingsModal();
    setupColorPickerModal();
    setupMidiLoadModal(); 
    setupControllerUI();
    setupControllerLaneLayout();
    initWorkspaceShell();
    initSettings();
    initHelp();
    initProjectIO({ renderAll, setupTrackPanel, setupRefTrackPanel, showToast });
    initUnsavedProtection();
    initAutosave({ renderAll, setupTrackPanel, showToast }).catch(error => console.warn('Autosave recovery initialization failed.', error));
    setupMobilePanel(); 
    window.addEventListener('qym:preferences-changed', event => {
        const p = event.detail;
        STATE.snap = p.snap;
        updateMetronomeVolume();
        syncMetronomePlaybackEnabled(p.metronomeEnabled);
        const metronomeButton = document.getElementById('btn-toggle-metronome');
        if (metronomeButton) {
            metronomeButton.classList.toggle('active', Boolean(p.metronomeEnabled));
            metronomeButton.setAttribute('aria-pressed', String(Boolean(p.metronomeEnabled)));
            metronomeButton.title = `Metronome: ${p.metronomeEnabled ? 'On' : 'Off'}`;
        }
        STATE.lastDuration = p.defaultNoteDuration;
        STATE.controllerMode = p.controllerMode;
        STATE.playbackRate = p.playbackRate;
        const snap = document.getElementById('snap-select'); if (snap) snap.value = p.snap;
        const rate = document.getElementById('rate-input'); if (rate) rate.value = p.playbackRate;
        const mode = document.getElementById('controller-mode'); if (mode) mode.value = p.controllerMode; refreshControllerUI();
        updateReferencePlaybackParams();
        renderAll();
    });
    setTool('draw');
    updateMobilePanel(); 
});

function refreshAudioEngine() {
    evaluateMuteSolo();
}

export function updateMobilePanel() {
    const dock = document.getElementById('mobile-edit-dock');
    if (!dock) return;
    dock.classList.toggle('show', isMobile);
    const lane = document.getElementById('controller-panel');
    const resizer = document.getElementById('controller-resizer');
    const laneOffset = lane ? lane.getBoundingClientRect().height + (resizer?.classList.contains('hidden') ? 0 : resizer.getBoundingClientRect().height) : 0;
    dock.style.bottom = `calc(18px + env(safe-area-inset-bottom) + ${Math.max(0, laneOffset)}px)`;
}

function setupMobilePanel() {
    const dock = document.getElementById('mobile-edit-dock');
    const panel = document.getElementById('mobile-edit-panel');
    const toggle = document.getElementById('mobile-edit-toggle');
    const setExpanded = expanded => {
        panel?.classList.toggle('compact', !expanded);
        if (toggle) {
            toggle.textContent = expanded ? '⌄' : '⌃';
            toggle.setAttribute('aria-expanded', String(expanded));
            toggle.title = expanded ? 'Collapse tools' : 'Expand tools';
            toggle.setAttribute('aria-label', expanded ? 'Collapse mobile editing tools' : 'Expand mobile editing tools');
        }
    };
    setExpanded(getPreferences().mobilePanelExpanded);
    toggle?.addEventListener('click', event => {
        event.stopPropagation();
        const expanded = panel?.classList.contains('compact');
        setExpanded(expanded);
        updatePreference('mobilePanelExpanded', expanded);
    });
    window.addEventListener('qym:preferences-changed', event => setExpanded(event.detail.mobilePanelExpanded));
    if (dock) {
        ['touchstart', 'touchmove', 'touchend', 'mousedown', 'mousemove', 'mouseup', 'click'].forEach(evt => {
            dock.addEventListener(evt, e => e.stopPropagation(), { passive: false });
        });
    }

    const btnCopy = document.getElementById('mbtn-copy');
    const btnCut = document.getElementById('mbtn-cut');
    const btnPaste = document.getElementById('mbtn-paste');
    const btnDelete = document.getElementById('mbtn-delete');
    
    const btnUp12 = document.getElementById('mbtn-up12');
    const btnDown12 = document.getElementById('mbtn-down12');
    const btnUp1 = document.getElementById('mbtn-up1');
    const btnDown1 = document.getElementById('mbtn-down1');

    if (btnCopy) btnCopy.addEventListener('click', () => { copyNotes(); showToast("Copied"); });
    if (btnCut) btnCut.addEventListener('click', () => { cutNotes(); renderAll(); updateMobilePanel(); showToast("Cut"); });
    if (btnPaste) btnPaste.addEventListener('click', () => { pasteNotes(); renderAll(); updateMobilePanel(); showToast("Pasted"); });
    if (btnDelete) btnDelete.addEventListener('click', () => {
        deleteSelectedNotes();
        saveHistory("Delete Selected");
        renderAll();
        updateMobilePanel();
    });

    if (btnUp12) btnUp12.addEventListener('click', () => shiftPitch(12));
    if (btnDown12) btnDown12.addEventListener('click', () => shiftPitch(-12));
    if (btnUp1) btnUp1.addEventListener('click', () => shiftPitch(1));
    if (btnDown1) btnDown1.addEventListener('click', () => shiftPitch(-1));
}

export function showToast(message) {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
    toast.style.color = '#fff';
    toast.style.padding = '8px 16px';
    toast.style.borderRadius = '4px';
    toast.style.fontSize = '12px';
    toast.style.boxShadow = '0 2px 10px rgba(0,0,0,0.5)';
    toast.style.opacity = '1';
    toast.style.transition = 'opacity 0.5s ease-in-out';
    toast.textContent = message;

    container.appendChild(toast);

    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 500);
    }, 2000);
}

function resizeCanvas() {
    const rollArea = document.getElementById('roll-area');
    const rect = rollArea.getBoundingClientRect();
    
    const gridCvs = document.getElementById('grid-canvas');
    const keyCvs = document.getElementById('keyboard-canvas');
    const timeCvs = document.getElementById('timeline-canvas');

    const gridContainer = document.getElementById('grid-container');
    const gridRect = gridContainer.getBoundingClientRect();
    const w = gridRect.width - 80;
    const h = gridRect.height;
    const controllerCvs = document.getElementById('controller-canvas');
    const controllerRow = document.getElementById('controller-canvas-row');
    const controllerRangeCvs = document.getElementById('controller-range-canvas');
    const controllerRangeRow = document.getElementById('controller-range-row');
    const controllerRulerCvs = document.getElementById('controller-value-ruler');

    gridCvs.width = Math.max(0, w);
    gridCvs.height = Math.max(0, h);
    keyCvs.width = 80;
    keyCvs.height = Math.max(0, h);
    timeCvs.width = Math.max(0, w);
    timeCvs.height = 30;
    if (controllerCvs && controllerRow) {
        const controllerRect = controllerRow.getBoundingClientRect();
        controllerCvs.width = Math.max(0, controllerRect.width - 80 - 14);
        controllerCvs.height = Math.max(0, controllerRect.height);
        if (controllerRulerCvs) {
            controllerRulerCvs.width = 80;
            controllerRulerCvs.height = Math.max(0, controllerRect.height);
        }
    }
    if (controllerRangeCvs && controllerRangeRow) {
        const rangeRect = controllerRangeRow.getBoundingClientRect();
        controllerRangeCvs.width = Math.max(0, rangeRect.width - 80 - 14);
        controllerRangeCvs.height = Math.max(0, rangeRect.height);
    }

    const scrollV = document.getElementById('scroll-v');
    const vContainer = document.getElementById('v-scroll-container');
    if (scrollV && vContainer) {
        scrollV.style.width = `${vContainer.clientHeight - 8}px`;
    }

    renderAll();
}


function setupControllerLaneLayout() {
    const panel = document.getElementById('controller-panel');
    const resizer = document.getElementById('controller-resizer');
    const collapseButton = document.getElementById('btn-controller-collapse');
    if (!panel || !resizer || !collapseButton) return;

    const applyLayout = (open, height = getPreferences().controllerLaneHeight) => {
        panel.style.setProperty('--controller-height', `${height}px`);
        panel.classList.toggle('collapsed', !open);
        resizer.classList.toggle('hidden', !open);
        collapseButton.textContent = open ? '−' : '+';
        collapseButton.title = open ? 'Collapse Controller Lane' : 'Expand Controller Lane';
        collapseButton.setAttribute('aria-expanded', String(open));
        resizeCanvas();
        updateMobilePanel();
    };
    const prefs = getPreferences();
    applyLayout(prefs.controllerLaneOpen, prefs.controllerLaneHeight);

    collapseButton.addEventListener('click', () => {
        const open = panel.classList.contains('collapsed');
        updatePreference('controllerLaneOpen', open);
        applyLayout(open, getPreferences().controllerLaneHeight);
    });

    let pointerStartY = 0;
    let heightStart = prefs.controllerLaneHeight;
    let resizing = false;
    resizer.addEventListener('pointerdown', event => {
        if (!panel.classList.contains('collapsed')) {
            resizing = true;
            pointerStartY = event.clientY;
            heightStart = panel.getBoundingClientRect().height;
            document.body.style.cursor = 'ns-resize';
            document.body.style.userSelect = 'none';
            resizer.setPointerCapture?.(event.pointerId);
            event.preventDefault();
        }
    });
    resizer.addEventListener('pointermove', event => {
        if (!resizing) return;
        const editorHeight = document.getElementById('editor-area')?.clientHeight || window.innerHeight;
        const maxHeight = Math.max(80, Math.min(420, editorHeight - 120));
        const nextHeight = Math.max(80, Math.min(maxHeight, heightStart + pointerStartY - event.clientY));
        panel.style.setProperty('--controller-height', `${nextHeight}px`);
        resizeCanvas();
        updateMobilePanel();
    });
    const stopResize = () => {
        if (!resizing) return;
        resizing = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        const finalHeight = Math.round(panel.getBoundingClientRect().height);
        updatePreference('controllerLaneHeight', finalHeight);
        updateMobilePanel();
    };
    resizer.addEventListener('pointerup', stopResize);
    resizer.addEventListener('pointercancel', stopResize);

    window.addEventListener('qym:preferences-changed', event => {
        const p = event.detail;
        applyLayout(p.controllerLaneOpen, p.controllerLaneHeight);
    });
}

function setupScrollbars() {
    const scrollH = document.getElementById('scroll-h');
    const scrollV = document.getElementById('scroll-v');
    let isDraggingH = false;
    let isDraggingV = false;

    const startH = () => isDraggingH = true;
    scrollH.addEventListener('mousedown', startH);
    scrollH.addEventListener('touchstart', startH, {passive: true});
    scrollH.addEventListener('input', (e) => {
        STATE.targetScrollTick = parseFloat(e.target.value);
        startLerpAnimation();
    });

    const startV = () => isDraggingV = true;
    scrollV.addEventListener('mousedown', startV);
    scrollV.addEventListener('touchstart', startV, {passive: true});
    scrollV.addEventListener('input', (e) => {
        STATE.targetScrollPitch = parseFloat(e.target.value);
        startLerpAnimation();
    });

    window.addEventListener('mouseup', () => { isDraggingH = false; isDraggingV = false; });
    window.addEventListener('touchend', () => { isDraggingH = false; isDraggingV = false; });

    function syncScrollbars() {
        if (!isDraggingH) {
            const canvasGrid = document.getElementById('grid-canvas');
            const visibleTicks = canvasGrid ? canvasGrid.width / Math.max(0.1, STATE.zoomX) : 0;
            const contentMax = Math.max(1000, getMaxTick() + visibleTicks);
            
            if (parseFloat(scrollH.max) < contentMax) {
                scrollH.max = contentMax + 500;
            } else if (parseFloat(scrollH.max) > contentMax + 3000) {
                scrollH.max = contentMax + 1000;
            }
            scrollH.value = STATE.scrollTick;
        }

        if (!isDraggingV) {
            scrollV.value = STATE.scrollPitch;
        }
        
        requestAnimationFrame(syncScrollbars);
    }
    requestAnimationFrame(syncScrollbars);
}

function setupTopMenuBar() {
    document.getElementById('menu-load-midi').addEventListener('click', (e) => {
        e.preventDefault();
        document.getElementById('hidden-midi-input').click();
    });
    document.getElementById('menu-export-midi').addEventListener('click', (e) => {
        e.preventDefault();
        exportToMIDI();
    });

    document.getElementById('menu-edit-undo').addEventListener('click', (e) => {
        e.preventDefault();
        if (STATE.isRecording || STATE.isCountingIn) return;
        const msg = performUndo();
        if (msg) showToast(msg);
        setupTrackPanel();
        refreshAudioEngine();
        renderAll();
        updateMobilePanel();
    });
    document.getElementById('menu-edit-redo').addEventListener('click', (e) => {
        e.preventDefault();
        if (STATE.isRecording || STATE.isCountingIn) return;
        const msg = performRedo();
        if (msg) showToast(msg);
        setupTrackPanel();
        refreshAudioEngine();
        renderAll();
        updateMobilePanel();
    });
    document.getElementById('menu-edit-cut').addEventListener('click', (e) => {
        e.preventDefault();
        cutNotes(); renderAll(); updateMobilePanel(); showToast("Cut");
    });
    document.getElementById('menu-edit-copy').addEventListener('click', (e) => {
        e.preventDefault();
        copyNotes(); showToast("Copied");
    });
    document.getElementById('menu-edit-paste').addEventListener('click', (e) => {
        e.preventDefault();
        pasteNotes(); renderAll(); updateMobilePanel(); showToast("Pasted");
    });
    document.getElementById('menu-edit-delete').addEventListener('click', (e) => {
        e.preventDefault();
        const selected = getSelectedNotes();
        if (selected.length > 0) {
            deleteSelectedNotes();
            saveHistory("Delete Selected");
            renderAll();
            updateMobilePanel();
        }
    });
    document.getElementById('menu-edit-selectall').addEventListener('click', (e) => {
        e.preventDefault();
        STATE.notes.forEach(n => n.selected = true);
        renderAll();
        updateMobilePanel();
    });
    document.getElementById('menu-edit-trans-up12').addEventListener('click', (e) => { e.preventDefault(); shiftPitch(12); });
    document.getElementById('menu-edit-trans-down12').addEventListener('click', (e) => { e.preventDefault(); shiftPitch(-12); });
    document.getElementById('menu-edit-trans-up1').addEventListener('click', (e) => { e.preventDefault(); shiftPitch(1); });
    document.getElementById('menu-edit-trans-down1').addEventListener('click', (e) => { e.preventDefault(); shiftPitch(-1); });

}

function setupToolbar() {
    const btnTogglePanel = document.getElementById('btn-toggle-panel');
    const panelContainer = document.getElementById('track-panel-container');
    btnTogglePanel.addEventListener('click', () => {
        panelContainer.classList.toggle('closed');
    });

    const btnMultiSelect = document.getElementById('btn-multi-select');
    if (btnMultiSelect) {
        btnMultiSelect.addEventListener('click', () => {
            STATE.multiSelectMode = !STATE.multiSelectMode;
            btnMultiSelect.classList.toggle('active', STATE.multiSelectMode);
            showToast(STATE.multiSelectMode ? "Multi-Select ON" : "Multi-Select OFF");
        });
    }

    document.getElementById('snap-select').addEventListener('change', e => {
        STATE.snap = parseInt(e.target.value, 10);
        updatePreference('snap', STATE.snap);
    });

    const bpmInput = document.getElementById('bpm-input');
    bpmInput.addEventListener('change', e => {
        // parseInt から parseFloat に変更して小数を許容
        let val = parseFloat(e.target.value);
        
        // 範囲を 10 〜 1000 に変更
        if (isNaN(val) || val < 10) val = 10;
        if (val > 1000) val = 1000;
        
        // 小数点以下第三位（0.000）のフォーマットにして入力欄に戻す
        e.target.value = val.toFixed(3);
        
        STATE.bpm = val;
        renderAll();
    });

    const rateInput = document.getElementById('rate-input');
    if (rateInput) {
        rateInput.addEventListener('change', e => {
            let val = parseFloat(e.target.value);
            if (isNaN(val)) val = 1.0;
            if (val < 0.25) val = 0.25;
            if (val > 2.0) val = 2.0;
            e.target.value = val;
            STATE.playbackRate = val;
            updatePreference('playbackRate', val);
            updateReferencePlaybackParams();
        });
    }

    const btnToggleMetronome = document.getElementById('btn-toggle-metronome');
    if (btnToggleMetronome) {
        const initialMetronomeEnabled = getPreferences().metronomeEnabled;
        btnToggleMetronome.classList.toggle('active', initialMetronomeEnabled);
        btnToggleMetronome.setAttribute('aria-pressed', String(initialMetronomeEnabled));
        btnToggleMetronome.title = `Metronome: ${initialMetronomeEnabled ? 'On' : 'Off'}`;
        btnToggleMetronome.addEventListener('click', () => {
            const nextEnabled = !getPreferences().metronomeEnabled;
            updatePreference('metronomeEnabled', nextEnabled);
        });
    }

    const btnToggleSpectro = document.getElementById('btn-toggle-spectro');
    if (btnToggleSpectro) {
        btnToggleSpectro.addEventListener('click', () => {
            STATE.showSpectrogram = !STATE.showSpectrogram;
            btnToggleSpectro.classList.toggle('active', STATE.showSpectrogram);
            renderAll();
        });
    }
    
    const transposeInput = document.getElementById('transpose-input');
    if (transposeInput) {
        transposeInput.addEventListener('change', e => {
            let val = parseInt(e.target.value, 10);
            if (isNaN(val)) val = 0;
            if (val < -24) val = -24;
            if (val > 24) val = 24;
            e.target.value = val;
            STATE.globalTranspose = val;
        });
    }

    const masterVolSlider = document.getElementById('master-vol-slider');
    if (masterVolSlider) {
        masterVolSlider.addEventListener('input', e => {
            let val = parseInt(e.target.value, 10);
            if (val >= 95 && val <= 105) { val = 100; e.target.value = val; }
            STATE.masterVolume = val / 100;
            updateMasterVolume();
            masterVolSlider.title = `Master Volume: ${val}%`;
            updateVolumeSliderProgress(masterVolSlider);
        });
        masterVolSlider.title = `Master Volume: 100%`;
        updateVolumeSliderProgress(masterVolSlider);
    }

    const btnRewind = document.getElementById('btn-rewind');
    if (btnRewind) {
        btnRewind.addEventListener('click', rewindToStart);
    }

    const btnAutoScroll = document.getElementById('btn-auto-scroll');
    if (btnAutoScroll) {
        btnAutoScroll.addEventListener('click', () => {
            STATE.autoScroll = !STATE.autoScroll;
            btnAutoScroll.classList.toggle('active', STATE.autoScroll);
        });
    }

    const btnLoop = document.getElementById('btn-loop');
    if (btnLoop) {
        btnLoop.addEventListener('click', () => {
            STATE.loopActive = !STATE.loopActive;
            btnLoop.classList.toggle('active', STATE.loopActive);
            renderAll();
        });
    }

    const tools =['draw', 'select', 'mute', 'delete'];
    tools.forEach(tool => {
        const btn = document.getElementById(`btn-${tool}`);
        btn.addEventListener('click', () => setTool(tool));
    });

    const btnUndo = document.getElementById('btn-undo');
    const btnRedo = document.getElementById('btn-redo');
    
    if (btnUndo) {
        btnUndo.addEventListener('click', () => {
            if (STATE.isRecording || STATE.isCountingIn) return;
            const msg = performUndo();
            if (msg) showToast(msg);
            setupTrackPanel(); 
            refreshAudioEngine();
            renderAll();
            updateMobilePanel();
        });
    }
    
    if (btnRedo) {
        btnRedo.addEventListener('click', () => {
            if (STATE.isRecording || STATE.isCountingIn) return;
            const msg = performRedo();
            if (msg) showToast(msg);
            setupTrackPanel();
            refreshAudioEngine();
            renderAll();
            updateMobilePanel();
        });
    }

    const hiddenInput = document.getElementById('hidden-midi-input');
    
    if (hiddenInput) {
        hiddenInput.addEventListener('change', async (e) => {
            if (e.target.files.length === 0) return;
            const file = e.target.files[0];
            try {
                const arrayBuffer = await file.arrayBuffer();
                pendingMidiData = parseMIDI(arrayBuffer);
                
                const validTracks = pendingMidiData.tracks.length;
                const titleEl = document.getElementById('midi-info-title');
                if (titleEl) titleEl.textContent = file.name;
                const textEl = document.getElementById('midi-info-text');
                if (textEl) textEl.textContent = `Tracks: ${validTracks}`;

                const modal = document.getElementById('midi-load-modal');
                if (modal) modal.classList.add('show');
            } catch (err) {
                alert('Error parsing MIDI file: ' + err.message);
            }
            e.target.value = ''; 
        });
    }
}

function setupRefTrackPanel() {
    const container = document.getElementById('ref-track-container');
    container.innerHTML = '';

    const refDiv = document.createElement('div');
    refDiv.className = 'ref-track-item';

    const topRow = document.createElement('div');
    topRow.className = 'track-item-top';

    const fileLabel = document.createElement('label');
    fileLabel.className = 'ref-file-label';
    fileLabel.innerHTML = `${ICON_FOLDER} Audio`; 
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'audio/*';
    fileInput.style.display = 'none';

    const fileNameDiv = document.createElement('div');
    fileNameDiv.className = 'ref-file-name';
    fileNameDiv.textContent = STATE.referenceTrack.fileName;

    const controlsDiv = document.createElement('div');
    controlsDiv.className = 'track-controls';

    const muteBtn = document.createElement('button');
    muteBtn.className = `tc-btn ${STATE.referenceTrack.isMuted ? 'muted' : ''}`;
    muteBtn.textContent = 'M';
    muteBtn.title = 'Mute';
    muteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        STATE.referenceTrack.isMuted = !STATE.referenceTrack.isMuted;
        muteBtn.classList.toggle('muted', STATE.referenceTrack.isMuted);
        updateReferenceVolume(); 
        refreshAudioEngine();
    });

    const soloBtn = document.createElement('button');
    soloBtn.className = `tc-btn ${STATE.referenceTrack.isSoloed ? 'soloed' : ''}`;
    soloBtn.textContent = 'S';
    soloBtn.title = 'Solo';
    soloBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        STATE.referenceTrack.isSoloed = !STATE.referenceTrack.isSoloed;
        soloBtn.classList.toggle('soloed', STATE.referenceTrack.isSoloed);
        if (STATE.referenceTrack.isSoloed && STATE.referenceTrack.isMuted) {
            STATE.referenceTrack.isMuted = false;
            muteBtn.classList.remove('muted');
        }
        updateReferenceVolume(); 
        refreshAudioEngine();
    });

    const settingsBtn = document.createElement('button');
    settingsBtn.className = 'tc-btn';
    settingsBtn.innerHTML = ICON_SETTINGS;
    settingsBtn.title = 'Reference Track & Analyzer Settings';
    settingsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openRefSettingsModal();
    });

    controlsDiv.appendChild(muteBtn);
    controlsDiv.appendChild(soloBtn);
    controlsDiv.appendChild(settingsBtn);

    topRow.appendChild(fileLabel);
    topRow.appendChild(fileNameDiv);
    topRow.appendChild(controlsDiv);

    const volContainer = document.createElement('div');
    volContainer.className = 'track-vol-container';
    const volLabel = document.createElement('label');
    volLabel.textContent = 'Vol';
    const volSlider = document.createElement('input');
    volSlider.type = 'range';
    volSlider.className = 'track-vol volume-slider';
    volSlider.min = '0';
    volSlider.max = '150';
    volSlider.value = Math.round(STATE.referenceTrack.volume * 100);
    updateVolumeSliderProgress(volSlider);

    volSlider.addEventListener('input', (e) => {
        let val = parseInt(e.target.value, 10);
        if (val >= 95 && val <= 105) { val = 100; e.target.value = val; }
        STATE.referenceTrack.volume = val / 100;
        volSlider.title = `Volume: ${val}%`;
        updateVolumeSliderProgress(volSlider);
        updateReferenceVolume(); 
    });
    volSlider.addEventListener('mousedown', e => e.stopPropagation());
    volSlider.addEventListener('touchstart', e => e.stopPropagation(), {passive: true});

    volContainer.appendChild(volLabel);
    volContainer.appendChild(volSlider);

    refDiv.appendChild(topRow);
    refDiv.appendChild(volContainer);
    container.appendChild(refDiv);

    fileInput.addEventListener('change', async (e) => {
        if (e.target.files.length > 0) {
            const file = e.target.files[0];
            fileNameDiv.textContent = 'Loading...';
            try {
                await loadReferenceAudio(file);
                fileNameDiv.textContent = file.name;
                
                const btnAnalyze = document.getElementById('btn-ref-analyze');
                if (btnAnalyze) btnAnalyze.disabled = false;
                
                if (confirm("Run audio analysis for spectrogram? (May take some time)")) {
                    openRefSettingsModal();
                    if (btnAnalyze) btnAnalyze.click();
                }
            } catch (err) {
                fileNameDiv.textContent = 'Error';
            }
        }
    });
    fileLabel.appendChild(fileInput);
}

function openRefSettingsModal() {
    const modal = document.getElementById('ref-settings-modal');
    if (!modal) return;

    document.getElementById('ref-spectro-opacity').value = Math.round((STATE.analyzerParams.opacity !== undefined ? STATE.analyzerParams.opacity : 0.8) * 100);
    document.getElementById('ref-quality-select').value = STATE.analyzerParams.quality || "1.0";
    document.getElementById('ref-gain-slider').value = STATE.analyzerParams.gain || 5.0;
    document.getElementById('ref-threshold-slider').value = STATE.analyzerParams.threshold !== undefined ? STATE.analyzerParams.threshold : 0.25;
    document.getElementById('ref-isolate-slider').value = STATE.analyzerParams.isolate !== undefined ? STATE.analyzerParams.isolate : 0.8;

    const btnAnalyze = document.getElementById('btn-ref-analyze');
    if (btnAnalyze) btnAnalyze.disabled = !STATE.referenceTrack.isLoaded;

    modal.classList.add('show');
}

function setupRefSettingsModal() {
    const modal = document.getElementById('ref-settings-modal');
    const closeBtn = document.getElementById('ref-settings-close');

    closeBtn.addEventListener('click', () => {
        modal.classList.remove('show');
    });

    const opacitySlider = document.getElementById('ref-spectro-opacity');
    opacitySlider.addEventListener('input', (e) => {
        STATE.analyzerParams.opacity = parseInt(e.target.value, 10) / 100;
        renderAll();
    });

    const qualitySelect = document.getElementById('ref-quality-select');
    qualitySelect.addEventListener('change', (e) => {
        STATE.analyzerParams.quality = e.target.value;
    });

    const gainSlider = document.getElementById('ref-gain-slider');
    gainSlider.addEventListener('input', (e) => {
        STATE.analyzerParams.gain = parseFloat(e.target.value);
        updateOffscreenCanvas();
        renderAll();
    });

    const thresholdSlider = document.getElementById('ref-threshold-slider');
    thresholdSlider.addEventListener('input', (e) => {
        STATE.analyzerParams.threshold = parseFloat(e.target.value);
        updateOffscreenCanvas();
        renderAll();
    });

    const isolateSlider = document.getElementById('ref-isolate-slider');
    isolateSlider.addEventListener('input', (e) => {
        STATE.analyzerParams.isolate = parseFloat(e.target.value);
        updateOffscreenCanvas();
        renderAll();
    });

    const btnAnalyze = document.getElementById('btn-ref-analyze');
    const progressContainer = document.getElementById('ref-analysis-progress-container');
    const progressFill = document.getElementById('ref-analysis-progress-fill');

    btnAnalyze.addEventListener('click', () => {
        if (!STATE.referenceTrack.buffer) return;

        btnAnalyze.disabled = true;
        btnAnalyze.textContent = "Analyzing...";
        progressContainer.style.display = 'block';
        progressFill.style.width = '0%';
        STATE.analyzerParams.isAnalyzing = true;

        startAnalysis(
            STATE.referenceTrack.buffer,
            STATE.analyzerParams.quality,
            (progress) => {
                const percent = Math.floor(progress * 100);
                progressFill.style.width = `${percent}%`;
                STATE.analyzerParams.progress = progress;
            },
            () => {
                btnAnalyze.disabled = false;
                btnAnalyze.textContent = "Analyze Audio";
                setTimeout(() => { progressContainer.style.display = 'none'; }, 1000);
                STATE.analyzerParams.isAnalyzing = false;

                STATE.showSpectrogram = true;
                const btnToggleSpectro = document.getElementById('btn-toggle-spectro');
                if (btnToggleSpectro) btnToggleSpectro.classList.add('active');

                renderAll();
                showToast("Audio analysis complete");
            }
        );
    });
}

let draggedTrackItem = null;
let draggedTrackItems = [];
let dragPlaceholder = null;
let dragGhost = null;
let dragMode = null;
let dragParentId = null;
let dragStartY = 0;
let dragScrollInterval = null;
let longPressTimeout = null;
let trackReorderPointerId = null;
let trackReorderStartY = 0;
let dragCurrentMouseY = 0;

export function setupTrackPanel() {
    const trackList = document.getElementById('track-list');
    trackList.innerHTML = '';
    if (getMelodicTrackCount() > MIDI_MELODIC_CHANNELS.length) {
        const warning = document.createElement('div');
        warning.className = 'channel-allocation-warning';
        warning.textContent = `MIDI channel limit exceeded: ${getMelodicTrackCount()} melodic tracks share 15 available channels.`;
        trackList.appendChild(warning);
    }

    STATE.tracks.forEach(track => {
        const currentTrackId = track.id;
        const itemDiv = document.createElement('div');
        
        const isSelected = STATE.selectedTrackIds.has(currentTrackId);
        const isActive = currentTrackId === STATE.activeTrackId;
        
        itemDiv.className = `track-item ${isSelected ? 'selected' : ''} ${isActive ? 'active' : ''}`;
        itemDiv.dataset.trackId = currentTrackId;

        const colorDiv = document.createElement('div');
        colorDiv.className = 'track-color-indicator';
        colorDiv.style.backgroundColor = track.color;
        colorDiv.title = "Click to change color";
        colorDiv.addEventListener('click', (e) => {
            e.stopPropagation();
            editingColorTrackId = currentTrackId;
            document.getElementById('color-picker-modal').classList.add('show');
        });

        const nameDiv = document.createElement('div');
        nameDiv.className = 'track-name';
        
        let transposeBadge = '';
        if (track.transpose) {
            const sign = track.transpose > 0 ? '+' : '';
            transposeBadge = `<span class="transpose-badge">[${sign}${track.transpose}]</span>`;
        }
        
        if (track.linkedTo !== null) {
            itemDiv.classList.add('is-linked');
            const sourceTrack = STATE.tracks.find(t => t.id === track.linkedTo);
            const sourceName = sourceTrack ? sourceTrack.name : 'Unknown';
            nameDiv.innerHTML = `${track.name} ${transposeBadge}<br><span style="font-size: 10px; color: #88ccff; font-weight: normal;">🔗 ${sourceName}</span><span class="midi-channel-chip">${track.trackType === 'drum' ? 'CH10 · DRUM' : `CH${getTrackMidiChannel(track) + 1}`}</span>`;
            nameDiv.title = "Double-click to rename (Linked Track)";
        } else {
            nameDiv.innerHTML = `${track.name} ${transposeBadge}<span class="midi-channel-chip">${track.trackType === 'drum' ? 'CH10 · DRUM' : `CH${getTrackMidiChannel(track) + 1}`}</span>`;
            nameDiv.title = "Double-click to rename";
        }
        
        nameDiv.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            const currentT = STATE.tracks.find(t => t.id === currentTrackId);
            if (!currentT) return;
            const newName = prompt("Enter new track name:", currentT.name);
            if (newName && newName.trim() !== '') {
                currentT.name = newName.trim();
                saveHistory("Rename Track");
                setupTrackPanel();
            }
        });

        const controlsDiv = document.createElement('div');
        controlsDiv.className = 'track-controls';

        // Mute ボタン
        const muteBtn = document.createElement('button');
        muteBtn.className = `tc-btn ${track.isMuted ? 'muted' : ''}`;
        muteBtn.textContent = 'M';
        muteBtn.title = 'Mute';
        muteBtn.addEventListener('click', (e) => {
            e.stopPropagation(); 
            const targetTrack = STATE.tracks.find(t => t.id === currentTrackId);
            if (!targetTrack) return;
            const newMuted = !targetTrack.isMuted;
            
            if (STATE.selectedTrackIds.has(currentTrackId)) {
                STATE.selectedTrackIds.forEach(id => {
                    const t = STATE.tracks.find(x => x.id === id);
                    if (t) t.isMuted = newMuted;
                });
            } else {
                targetTrack.isMuted = newMuted;
            }
            
            saveHistory("Toggle Mute");
            updateReferenceVolume(); 
            refreshAudioEngine();
            setupTrackPanel();
            renderAll();
        });

        // Solo ボタン
        const soloBtn = document.createElement('button');
        soloBtn.className = `tc-btn ${track.isSoloed ? 'soloed' : ''}`;
        soloBtn.textContent = 'S';
        soloBtn.title = 'Solo';
        soloBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const targetTrack = STATE.tracks.find(t => t.id === currentTrackId);
            if (!targetTrack) return;
            const newSoloed = !targetTrack.isSoloed;

            if (STATE.selectedTrackIds.has(currentTrackId)) {
                STATE.selectedTrackIds.forEach(id => {
                    const t = STATE.tracks.find(x => x.id === id);
                    if (t) {
                        t.isSoloed = newSoloed;
                        if (newSoloed && t.isMuted) t.isMuted = false;
                    }
                });
            } else {
                targetTrack.isSoloed = newSoloed;
                if (newSoloed && targetTrack.isMuted) targetTrack.isMuted = false;
            }
            
            saveHistory("Toggle Solo");
            updateReferenceVolume(); 
            refreshAudioEngine();
            setupTrackPanel();
            renderAll();
        });

        const synthBtn = document.createElement('button');
        synthBtn.className = 'tc-btn';
        synthBtn.innerHTML = ICON_SETTINGS;
        synthBtn.title = 'Synth Settings';
        synthBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openSynthModal(currentTrackId);
        });

        const menuBtn = document.createElement('button');
        menuBtn.className = 'tc-btn menu-btn';
        menuBtn.innerHTML = ICON_MENU;
        menuBtn.title = 'Menu';
        menuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            showTrackMenu(e, currentTrackId);
        });

        controlsDiv.appendChild(muteBtn);
        controlsDiv.appendChild(soloBtn);
        controlsDiv.appendChild(synthBtn);
        controlsDiv.appendChild(menuBtn);

        const topRow = document.createElement('div');
        topRow.className = 'track-item-top';
        topRow.appendChild(colorDiv);
        topRow.appendChild(nameDiv);
        topRow.appendChild(controlsDiv);

        const volContainer = document.createElement('div');
        volContainer.className = 'track-vol-container';
        
        const dragHandle = document.createElement('div');
        dragHandle.className = 'track-drag-handle';
        dragHandle.innerHTML = ICON_DRAG;
        dragHandle.title = "Drag to reorder (Long press on mobile)";
        
        const startDrag = clientY => {
            if (draggedTrackItem) return;

            const sourceTrack = STATE.tracks.find(track => track.id === currentTrackId);
            if (!sourceTrack) return;

            dragMode = sourceTrack.linkedTo === null ? 'parent' : 'child';
            dragParentId = dragMode === 'parent' ? sourceTrack.id : sourceTrack.linkedTo;
            const movingIds = dragMode === 'parent'
                ? new Set([sourceTrack.id, ...STATE.tracks.filter(track => track.linkedTo === sourceTrack.id).map(track => track.id)])
                : new Set([sourceTrack.id]);

            const allTrackItems = Array.from(trackList.children)
                .filter(element => element.classList.contains('track-item'));
            draggedTrackItems = allTrackItems.filter(element => movingIds.has(Number(element.dataset.trackId)));
            if (!draggedTrackItems.length) {
                dragMode = null;
                dragParentId = null;
                return;
            }

            draggedTrackItem = itemDiv;
            dragStartY = clientY;
            dragCurrentMouseY = clientY;

            const listRect = trackList.getBoundingClientRect();
            const firstRect = draggedTrackItems[0].getBoundingClientRect();
            const totalHeight = draggedTrackItems.reduce((sum, element) => sum + element.offsetHeight, 0);

            dragPlaceholder = document.createElement('div');
            dragPlaceholder.className = 'track-reorder-placeholder';
            dragPlaceholder.style.height = `${totalHeight}px`;
            dragPlaceholder.style.flex = `0 0 ${totalHeight}px`;
            dragPlaceholder.style.boxSizing = 'border-box';
            dragPlaceholder.style.margin = '0';
            dragPlaceholder.style.border = '1px dashed var(--accent)';
            dragPlaceholder.style.borderRadius = '4px';
            dragPlaceholder.style.background = 'rgba(255, 170, 102, 0.07)';
            trackList.insertBefore(dragPlaceholder, draggedTrackItems[0]);
            draggedTrackItems.forEach(element => element.remove());

            dragGhost = document.createElement('div');
            dragGhost.className = 'track-reorder-ghost';
            dragGhost.style.position = 'absolute';
            dragGhost.style.left = '0px';
            dragGhost.style.top = `${firstRect.top - listRect.top + trackList.scrollTop}px`;
            dragGhost.style.width = `${trackList.clientWidth}px`;
            dragGhost.style.display = 'flex';
            dragGhost.style.flexDirection = 'column';
            dragGhost.style.pointerEvents = 'none';
            dragGhost.style.zIndex = '3001';
            dragGhost.style.opacity = '0.96';
            dragGhost.style.filter = 'drop-shadow(0 5px 10px rgba(0,0,0,0.45))';
            draggedTrackItems.forEach(element => {
                const clone = element.cloneNode(true);
                clone.classList.add('dragging');
                clone.style.width = '100%';
                clone.style.boxSizing = 'border-box';
                dragGhost.appendChild(clone);
            });
            trackList.appendChild(dragGhost);
            document.body.style.cursor = 'grabbing';

            startDragScrollLoop();
        };

        dragHandle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || trackReorderPointerId !== null || draggedTrackItem) return;
            event.preventDefault();
            trackReorderPointerId = event.pointerId;
            trackReorderStartY = event.clientY;
            dragCurrentMouseY = event.clientY;
            // Capture on the stable list container, not on the handle nested
            // inside the item that is physically moved during reordering.
            trackList.setPointerCapture?.(event.pointerId);

            if (event.pointerType === 'touch') {
                longPressTimeout = setTimeout(() => {
                    if (trackReorderPointerId === event.pointerId && Math.abs(dragCurrentMouseY - trackReorderStartY) <= 8) {
                        startDrag(trackReorderStartY);
                    }
                    longPressTimeout = null;
                }, 400);
            } else {
                startDrag(event.clientY);
            }
        });

        const volLabel = document.createElement('label');
        volLabel.textContent = 'Vol';
        const volSlider = document.createElement('input');
        volSlider.type = 'range';
        volSlider.className = 'track-vol volume-slider';
        volSlider.min = '0';
        volSlider.max = '150';
        volSlider.value = Math.round((track.volume !== undefined ? track.volume : 1.0) * 100);
        volSlider.title = `Volume: ${volSlider.value}%`;
        updateVolumeSliderProgress(volSlider);
        
        volSlider.addEventListener('input', (e) => {
            let val = parseInt(e.target.value, 10);
            if (val >= 95 && val <= 105) {
                val = 100;
                e.target.value = val;
            }
            const newVol = val / 100;
            volSlider.title = `Volume: ${val}%`;
            updateVolumeSliderProgress(volSlider);

            if (STATE.selectedTrackIds.has(currentTrackId)) {
                STATE.selectedTrackIds.forEach(id => {
                    const t = STATE.tracks.find(x => x.id === id);
                    if (t) t.volume = newVol;
                });
                document.querySelectorAll('.track-item.selected .track-vol').forEach(slider => {
                    slider.value = val;
                    updateVolumeSliderProgress(slider);
                });
            } else {
                const targetTrack = STATE.tracks.find(t => t.id === currentTrackId);
                if (targetTrack) targetTrack.volume = newVol;
            }
        });
        
        volSlider.addEventListener('change', () => {
            saveHistory("Change Volume");
        });

        volSlider.addEventListener('mousedown', e => e.stopPropagation());
        volSlider.addEventListener('touchstart', e => e.stopPropagation(), {passive: true});

        volContainer.appendChild(dragHandle); 
        volContainer.appendChild(volLabel);
        volContainer.appendChild(volSlider);

        itemDiv.appendChild(topRow);
        itemDiv.appendChild(volContainer);

        // トラッククリック時の選択処理
        itemDiv.addEventListener('click', (e) => {
            if (STATE.multiSelectMode || e.shiftKey) {
                // 複数選択モードまたはShiftキー押下
                if (STATE.selectedTrackIds.has(currentTrackId)) {
                    if (STATE.selectedTrackIds.size > 1) {
                        STATE.selectedTrackIds.delete(currentTrackId);
                        if (STATE.activeTrackId === currentTrackId) {
                            STATE.activeTrackId = Array.from(STATE.selectedTrackIds)[0];
                        }
                    }
                } else {
                    STATE.selectedTrackIds.add(currentTrackId);
                    STATE.activeTrackId = currentTrackId;
                }
                setupTrackPanel();
                renderAll();
                updateMobilePanel();
            } else {
                // 通常の単一選択クリック
                if (STATE.activeTrackId !== currentTrackId || STATE.selectedTrackIds.size > 1) {
                    clearSelection(); // ピアノロール上のノート選択解除
                    STATE.activeTrackId = currentTrackId;
                    STATE.selectedTrackIds.clear();
                    STATE.selectedTrackIds.add(currentTrackId);
                    setupTrackPanel();
                    renderAll();
                    updateMobilePanel();
                }
            }
        });

        trackList.appendChild(itemDiv);
    });

    const addBtn = document.createElement('div');
    addBtn.id = 'btn-add-track';
    addBtn.textContent = '+ Add Track';
    addBtn.addEventListener('click', () => {
        addTrack();
        saveHistory("Add Track");
        setupTrackPanel();
    });
    trackList.appendChild(addBtn);
    refreshControllerUI();
}

function handleDragMove(clientY) {
    if (!dragGhost || !draggedTrackItem || !dragPlaceholder) return;

    const trackList = document.getElementById('track-list');
    const listRect = trackList.getBoundingClientRect();
    const mouseY = clientY - listRect.top + trackList.scrollTop;
    const newTop = mouseY - (dragGhost.offsetHeight / 2);
    dragGhost.style.top = `${newTop}px`;

    const remainingItems = Array.from(trackList.children)
        .filter(element => element.classList.contains('track-item') && !element.classList.contains('dragging'));

    if (dragMode === 'child') {
        // A linked child may only be placed relative to another child of the
        // exact same parent. Hovering over the parent or another group is ignored.
        const siblings = remainingItems.filter(element => {
            const track = STATE.tracks.find(item => item.id === Number(element.dataset.trackId));
            return track?.linkedTo === dragParentId;
        });
        const targetItem = siblings.find(element => {
            const top = element.offsetTop;
            return mouseY >= top && mouseY <= top + element.offsetHeight;
        });
        if (!targetItem) return;

        const insertAfter = mouseY >= targetItem.offsetTop + targetItem.offsetHeight / 2;
        const anchor = insertAfter ? targetItem.nextElementSibling : targetItem;
        trackList.insertBefore(dragPlaceholder, anchor || dragGhost);
        return;
    }

    if (dragMode !== 'parent') return;

    // Treat every remaining parent and its linked children as one drop target.
    const groups = new Map();
    remainingItems.forEach(element => {
        const track = STATE.tracks.find(item => item.id === Number(element.dataset.trackId));
        if (!track) return;
        const rootId = track.linkedTo === null ? track.id : track.linkedTo;
        if (rootId === dragParentId) return;
        if (!groups.has(rootId)) groups.set(rootId, []);
        groups.get(rootId).push(element);
    });

    for (const groupItems of groups.values()) {
        const top = Math.min(...groupItems.map(element => element.offsetTop));
        const bottom = Math.max(...groupItems.map(element => element.offsetTop + element.offsetHeight));
        if (mouseY < top || mouseY > bottom) continue;

        const insertBeforeGroup = mouseY < top + (bottom - top) / 2;
        const anchor = insertBeforeGroup
            ? groupItems[0]
            : groupItems[groupItems.length - 1].nextElementSibling;
        trackList.insertBefore(dragPlaceholder, anchor || dragGhost);
        break;
    }
}

function stopDrag(cancelled = false) {
    if (longPressTimeout) clearTimeout(longPressTimeout);
    longPressTimeout = null;
    trackReorderPointerId = null;

    if (!draggedTrackItem) return;

    const trackList = document.getElementById('track-list');
    if (dragScrollInterval) {
        cancelAnimationFrame(dragScrollInterval);
        dragScrollInterval = null;
    }

    if (!cancelled && dragPlaceholder?.parentNode === trackList) {
        // Reinsert the dragged block at the placeholder before deriving the
        // canonical state order from the visible list.
        draggedTrackItems.forEach(element => trackList.insertBefore(element, dragPlaceholder));
        dragPlaceholder.remove();
        dragPlaceholder = null;

        const orderedIds = Array.from(trackList.children)
            .filter(element => element.classList.contains('track-item') && !element.classList.contains('dragging'))
            .map(element => Number(element.dataset.trackId));
        const newTracksArray = orderedIds
            .map(id => STATE.tracks.find(track => track.id === id))
            .filter(Boolean);

        let orderChanged = newTracksArray.length === STATE.tracks.length
            && newTracksArray.some((track, index) => STATE.tracks[index]?.id !== track.id);
        if (orderChanged && newTracksArray.length === STATE.tracks.length) {
            STATE.tracks = newTracksArray;
            saveHistory('Reorder Tracks');
            renderAll();
        }
    }

    dragGhost?.remove();
    dragPlaceholder?.remove();
    dragGhost = null;
    dragPlaceholder = null;
    draggedTrackItem = null;
    draggedTrackItems = [];
    dragMode = null;
    dragParentId = null;
    document.body.style.cursor = 'default';

    // Rebuild from STATE in both success and cancellation paths. This also
    // restores the original order if an invalid drop or pointer cancellation occurs.
    setupTrackPanel();
}

window.addEventListener('pointermove', event => {
    if (trackReorderPointerId !== event.pointerId) return;
    dragCurrentMouseY = event.clientY;
    if (!draggedTrackItem && longPressTimeout && Math.abs(event.clientY - trackReorderStartY) > 8) {
        clearTimeout(longPressTimeout);
        longPressTimeout = null;
    }
    if (draggedTrackItem) {
        handleDragMove(event.clientY);
        if (event.pointerType === 'touch') event.preventDefault();
    }
});

window.addEventListener('pointerup', event => {
    if (trackReorderPointerId !== event.pointerId) return;
    stopDrag(false);
});
window.addEventListener('pointercancel', event => {
    if (trackReorderPointerId !== event.pointerId) return;
    stopDrag(true);
});
window.addEventListener('lostpointercapture', event => {
    if (trackReorderPointerId !== event.pointerId) return;
    stopDrag(true);
});

function startDragScrollLoop() {
    const trackList = document.getElementById('track-list');
    
    function loop() {
        if (!draggedTrackItem) return;
        
        const rect = trackList.getBoundingClientRect();
        const threshold = 30; 
        const scrollSpeed = 5;

        if (dragCurrentMouseY < rect.top + threshold) {
            trackList.scrollTop -= scrollSpeed;
            handleDragMove(dragCurrentMouseY); 
        } else if (dragCurrentMouseY > rect.bottom - threshold) {
            trackList.scrollTop += scrollSpeed;
            handleDragMove(dragCurrentMouseY);
        }
        
        dragScrollInterval = requestAnimationFrame(loop);
    }
    dragScrollInterval = requestAnimationFrame(loop);
}

function showTrackMenu(e, trackId) {
    const menu = document.getElementById('track-context-menu');
    const trigger = e.currentTarget || e.target.closest('.menu-btn') || e.target;
    const triggerRect = trigger.getBoundingClientRect();

    // Show first so the menu's real dimensions can be measured, then position
    // it above or below the trigger while keeping every edge inside the viewport.
    menu.style.top = '0px';
    menu.style.left = '0px';
    menu.classList.add('show');
    const isSelected = STATE.selectedTrackIds.has(trackId);
    const targetIds = isSelected ? Array.from(STATE.selectedTrackIds) : [trackId];

    const track = STATE.tracks.find(t => t.id === trackId);
    const linkMenuBtn = document.getElementById('ctx-menu-link');
    if (track && track.linkedTo !== null) {
        linkMenuBtn.style.display = 'none';
    } else {
        linkMenuBtn.style.display = 'block';
    }

    const mergeMenuBtn = document.getElementById('ctx-menu-merge');
    if (mergeMenuBtn) {
        mergeMenuBtn.style.display = (isSelected && STATE.selectedTrackIds.size >= 2) ? 'block' : 'none';
    }
    const quantizeMenuBtn = document.getElementById('ctx-menu-quantize');
    if (quantizeMenuBtn) {
        quantizeMenuBtn.style.display = track && track.linkedTo == null ? 'block' : 'none';
        quantizeMenuBtn.onclick = (ev) => {
            ev.preventDefault();
            menu.classList.remove('show');
            if (STATE.isRecording || STATE.isPlaying) {
                showToast('Stop playback before quantizing');
                return;
            }
            openQuantizeModal(trackId, quantizedTrack => {
                showToast(`Quantized ${quantizedTrack.name}`);
            });
        };
    }

    // Measure after track-dependent menu items have been shown/hidden.
    // visualViewport offsets matter on mobile when the page is zoomed or panned.
    const viewport = window.visualViewport;
    const margin = 8;
    const viewportLeft = viewport?.offsetLeft || 0;
    const viewportTop = viewport?.offsetTop || 0;
    const viewportWidth = viewport?.width || document.documentElement.clientWidth || window.innerWidth;
    const viewportHeight = viewport?.height || document.documentElement.clientHeight || window.innerHeight;
    menu.style.maxHeight = `${Math.max(80, viewportHeight - margin * 2)}px`;
    menu.style.overflowY = 'auto';
    const menuRect = menu.getBoundingClientRect();
    const visibleLeft = viewportLeft + margin;
    const visibleRight = viewportLeft + viewportWidth - margin;
    const visibleTop = viewportTop + margin;
    const visibleBottom = viewportTop + viewportHeight - margin;
    const spaceBelow = visibleBottom - triggerRect.bottom;
    const spaceAbove = triggerRect.top - visibleTop;
    let top;
    if (spaceBelow >= menuRect.height || spaceBelow >= spaceAbove) {
        top = Math.min(triggerRect.bottom + 4, visibleBottom - menuRect.height);
    } else {
        top = Math.max(visibleTop, triggerRect.top - menuRect.height - 4);
    }
    top = Math.max(visibleTop, Math.min(visibleBottom - menuRect.height, top));

    const preferredLeft = triggerRect.right - menuRect.width;
    const left = Math.max(visibleLeft, Math.min(visibleRight - menuRect.width, preferredLeft));
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;

    document.getElementById('ctx-menu-duplicate').onclick = (ev) => {
        ev.preventDefault();
        duplicateTracks(targetIds);
        saveHistory(`Duplicate Track${targetIds.length > 1 ? 's' : ''}`);
        setupTrackPanel();
        renderAll();
        menu.classList.remove('show');
    };

    document.getElementById('ctx-menu-link').onclick = (ev) => {
        ev.preventDefault();
        createLinkedTracks(targetIds);
        saveHistory(`Link Track${targetIds.length > 1 ? 's' : ''}`);
        setupTrackPanel();
        renderAll();
        menu.classList.remove('show');
    };

    const separateMenuBtn = document.getElementById('ctx-menu-separate');
    if (separateMenuBtn) {
        separateMenuBtn.onclick = (ev) => {
            ev.preventDefault();
            const changed = separateHarmonies(targetIds);
            if (changed) {
                saveHistory(`Separate Harmonies`);
                setupTrackPanel();
                renderAll();
                showToast("Harmonies separated");
            } else {
                showToast("No chords to separate");
            }
            menu.classList.remove('show');
        };
    }

    if (mergeMenuBtn) {
        mergeMenuBtn.onclick = (ev) => {
            ev.preventDefault();
            const merged = mergeTracks(STATE.selectedTrackIds);
            if (merged) {
                saveHistory("Merge Tracks");
                setupTrackPanel();
                renderAll();
                showToast("Tracks merged");
            }
            menu.classList.remove('show');
        };
    }

    const generatorActions = [
        ['ctx-menu-arpeggiator', 'arpeggio'],
        ['ctx-menu-voicing', 'voicing'],
        ['ctx-menu-harmony', 'harmony']
    ];
    generatorActions.forEach(([elementId, mode]) => {
        const button = document.getElementById(elementId);
        if (!button) return;
        button.onclick = (ev) => {
            ev.preventDefault();
            menu.classList.remove('show');
            openMusicTools(trackId, mode);
        };
    });

    document.getElementById('ctx-menu-delete').onclick = (ev) => {
        ev.preventDefault();
        deleteTracks(targetIds);
        saveHistory(`Delete Track${targetIds.length > 1 ? 's' : ''}`);
        setupTrackPanel();
        renderAll();
        menu.classList.remove('show');
    };
}

const KNOB_CONFIG = {
    attack:  { min: 0.1, max: 1000, log: true },
    decay:   { min: 1,   max: 2000, log: true },
    sustain: { min: 0,   max: 100,  log: false },
    release: { min: 1,   max: 3000, log: true },
    swing:   { min: 0,   max: 100,  log: false }
};

function valToRatio(val, min, max, isLog) {
    if (isLog) return Math.log(val / min) / Math.log(max / min);
    return (val - min) / (max - min);
}

function ratioToVal(ratio, min, max, isLog) {
    if (isLog) return min * Math.pow(max / min, ratio);
    return min + ratio * (max - min);
}

function formatKnobValue(param, val) {
    if (param === 'sustain' || param === 'swing') return Math.round(val) + '%';
    if (val >= 100) return Math.round(val) + 'ms';
    if (val >= 10) return val.toFixed(1) + 'ms';
    return val.toFixed(2) + 'ms';
}

function updateKnobVisual(param, ratio, displayValue) {
    const wrapper = document.querySelector(`.knob-wrapper[data-param="${param}"]`);
    if (!wrapper) return;
    const circleVal = wrapper.querySelector('.knob-val');
    const disp = wrapper.querySelector('.knob-value-disp');
    const knob = wrapper.querySelector('.knob');
    if (knob && param === 'swing') {
        knob.setAttribute('aria-valuenow', String(Math.round(displayValue)));
        knob.setAttribute('aria-valuetext', `${Math.round(displayValue)} percent`);
    }
    
    const maxOffset = 70.686;
    const offset = maxOffset - (ratio * maxOffset);
    circleVal.style.strokeDashoffset = offset;
    
    disp.textContent = formatKnobValue(param, displayValue);
}

function setupSynthModal() {
    const modal = document.getElementById('synth-modal');
    const closeBtn = document.getElementById('modal-close');
    const channelSelect = document.getElementById('synth-midi-channel');
    const voiceSettings = document.getElementById('synth-voice-settings');
    const refreshVoiceVisibility = () => {
        const track = STATE.tracks.find(item => item.id === editingTrackId);
        if (!track) return;
        if (voiceSettings) voiceSettings.style.display = getTrackMidiChannel(track) === 9 ? 'none' : '';
        if (channelSelect) channelSelect.disabled = track.linkedTo != null;
    };
    channelSelect?.addEventListener('change', event => {
        if (!editingTrackId) return;
        const track = STATE.tracks.find(item => item.id === editingTrackId);
        if (!track || track.linkedTo != null) return;
        const newChannel = Number(event.target.value);
        if (getTrackMidiChannel(track) === newChannel) return;
        stopTrackSounds(track.id);
        STATE.tracks.filter(item => item.linkedTo === track.id).forEach(item => stopTrackSounds(item.id));
        setTrackMidiChannel(track, newChannel);
        refreshVoiceVisibility();
        setupTrackPanel();
        renderAll();
    });
    
    document.getElementById('synth-waveform').addEventListener('change', (e) => {
        if (editingTrackId) {
            const val = e.target.value;
            const targetIds = STATE.selectedTrackIds.has(editingTrackId) ? Array.from(STATE.selectedTrackIds) : [editingTrackId];
            targetIds.forEach(id => {
                const t = STATE.tracks.find(x => x.id === id);
                if (t) t.waveform = val;
            });
        }
    });

    const swingDivisionSelect = document.getElementById('swing-division');
    swingDivisionSelect?.addEventListener('change', event => {
        if (!editingTrackId) return;
        const value = [8, 16, 32].includes(Number(event.target.value)) ? Number(event.target.value) : 16;
        const targetIds = STATE.selectedTrackIds.has(editingTrackId) ? Array.from(STATE.selectedTrackIds) : [editingTrackId];
        targetIds.forEach(id => {
            const target = STATE.tracks.find(track => track.id === id);
            if (target) target.swingDivision = value;
        });
    });

    document.getElementById('synth-transpose').addEventListener('change', (e) => {
        if (editingTrackId) {
            let val = parseInt(e.target.value, 10);
            if (isNaN(val)) val = 0;
            if (val < -48) val = -48;
            if (val > 48) val = 48;
            e.target.value = val;
            
            const targetIds = STATE.selectedTrackIds.has(editingTrackId) ? Array.from(STATE.selectedTrackIds) : [editingTrackId];
            targetIds.forEach(id => {
                const t = STATE.tracks.find(x => x.id === id);
                if (t) t.transpose = val;
            });
            setupTrackPanel(); 
        }
    });

    let activeKnob = null;
    let startY = 0;
    let startRatio = 0;

    const beginDrag = (param, clientY) => {
        activeKnob = param;
        startY = clientY;
        
        const track = STATE.tracks.find(t => t.id === editingTrackId);
        if (!track) return;
        let currentVal = 0;
        if (param === 'attack') currentVal = track.attack * 1000;
        else if (param === 'decay') currentVal = track.decay * 1000;
        else if (param === 'sustain') currentVal = track.sustain * 100;
        else if (param === 'release') currentVal = track.release * 1000;
        else if (param === 'swing') currentVal = Number(track.swing ?? 0);
        
        const config = KNOB_CONFIG[param];
        startRatio = valToRatio(currentVal, config.min, config.max, config.log);
        document.body.style.cursor = 'ns-resize';
    };

    document.querySelectorAll('.knob').forEach(knob => {
        const param = knob.closest('.knob-wrapper').dataset.param;
        knob.addEventListener('mousedown', e => {
            beginDrag(param, e.clientY);
            e.preventDefault();
        });
        knob.addEventListener('touchstart', e => {
            beginDrag(param, e.touches[0].clientY);
            e.preventDefault(); 
        }, {passive: false});
        if (param === 'swing') {
            knob.addEventListener('keydown', e => {
                const track = STATE.tracks.find(t => t.id === editingTrackId);
                if (!track) return;
                let nextValue = Number(track.swing ?? 0);
                if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nextValue = Math.min(100, nextValue + 1);
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nextValue = Math.max(0, nextValue - 1);
                else if (e.key === 'Home') nextValue = 0;
                else if (e.key === 'End') nextValue = 100;
                else return;
                e.preventDefault();
                const targetIds = STATE.selectedTrackIds.has(editingTrackId) ? Array.from(STATE.selectedTrackIds) : [editingTrackId];
                targetIds.forEach(id => {
                    const target = STATE.tracks.find(t => t.id === id);
                    if (target) target.swing = nextValue;
                });
                const config = KNOB_CONFIG.swing;
                const ratio = valToRatio(nextValue, config.min, config.max, config.log);
                updateKnobVisual('swing', ratio, nextValue);
            });
        }
    });

    const handleKnobMove = (clientY) => {
        const dy = startY - clientY; 
        let ratio = startRatio + (dy / 150);
        ratio = Math.max(0, Math.min(1, ratio));
        
        const config = KNOB_CONFIG[activeKnob];
        let val = ratioToVal(ratio, config.min, config.max, config.log);
        if (activeKnob === 'swing' || activeKnob === 'sustain') val = Math.round(val);
        
        updateKnobVisual(activeKnob, ratio, val);
        
        const targetIds = STATE.selectedTrackIds.has(editingTrackId) ? Array.from(STATE.selectedTrackIds) : [editingTrackId];
        targetIds.forEach(id => {
            const track = STATE.tracks.find(t => t.id === id);
            if (!track) return;
            if (activeKnob === 'attack') track.attack = val / 1000;
            else if (activeKnob === 'decay') track.decay = val / 1000;
            else if (activeKnob === 'sustain') track.sustain = val / 100;
            else if (activeKnob === 'release') track.release = val / 1000;
            else if (activeKnob === 'swing') track.swing = Math.max(0, Math.min(100, val));
        });
    };

    window.addEventListener('mousemove', e => {
        if (activeKnob) handleKnobMove(e.clientY);
    });
    
    window.addEventListener('touchmove', e => {
        if (activeKnob) {
            handleKnobMove(e.touches[0].clientY);
            e.preventDefault();
        }
    }, {passive: false});

    const endDrag = () => {
        if (activeKnob) {
            activeKnob = null;
            document.body.style.cursor = 'default';
        }
    };
    
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('touchend', endDrag);

    closeBtn.addEventListener('click', () => {
        modal.classList.remove('show');
        if (editingTrackId) {
            const track = STATE.tracks.find(t => t.id === editingTrackId);
            if (JSON.stringify(initialSynthSettings) !== JSON.stringify(track)) {
                saveHistory("Edit Synth Settings");
            }
        }
        editingTrackId = null;
        initialSynthSettings = null;
    });
}

function openSynthModal(trackId) {
    const track = STATE.tracks.find(t => t.id === trackId);
    if (!track) return;
    
    editingTrackId = trackId;
    initialSynthSettings = JSON.parse(JSON.stringify(track)); 
    
    document.getElementById('modal-track-name').textContent = `${track.name} Settings`;
    document.getElementById('synth-midi-channel').value = String(getTrackMidiChannel(track));
    document.getElementById('synth-waveform').value = track.waveform;
    document.getElementById('synth-transpose').value = track.transpose || 0; 
    const swingDivisionSelect = document.getElementById('swing-division');
    if (swingDivisionSelect) swingDivisionSelect.value = String([8, 16, 32].includes(Number(track.swingDivision)) ? Number(track.swingDivision) : 16);
    
    ['attack', 'decay', 'sustain', 'release', 'swing'].forEach(param => {
        let val = 0;
        if (param === 'attack') val = track.attack * 1000;
        else if (param === 'decay') val = track.decay * 1000;
        else if (param === 'sustain') val = track.sustain * 100;
        else if (param === 'release') val = track.release * 1000;
        else if (param === 'swing') val = Number(track.swing ?? 0);
        
        const config = KNOB_CONFIG[param];
        const ratio = valToRatio(val, config.min, config.max, config.log);
        updateKnobVisual(param, Math.max(0, Math.min(1, ratio)), val);
    });
    
    document.getElementById('synth-modal').classList.add('show');
    const voiceSettings = document.getElementById('synth-voice-settings');
    if (voiceSettings) voiceSettings.style.display = getTrackMidiChannel(track) === 9 ? 'none' : '';
    const channelSelect = document.getElementById('synth-midi-channel');
    if (channelSelect) channelSelect.disabled = track.linkedTo != null;
}

function setupColorPickerModal() {
    const modal = document.getElementById('color-picker-modal');
    const closeBtn = document.getElementById('color-modal-close');
    const grid = document.getElementById('color-grid');
    
    TRACK_COLORS_PALETTE.forEach(colorObj => {
        const cell = document.createElement('div');
        cell.className = 'color-cell';
        cell.style.backgroundColor = colorObj.fill;
        cell.addEventListener('click', () => {
            if (editingColorTrackId) {
                const targetIds = STATE.selectedTrackIds.has(editingColorTrackId) ? Array.from(STATE.selectedTrackIds) : [editingColorTrackId];
                let changed = false;
                targetIds.forEach(id => {
                    const track = STATE.tracks.find(t => t.id === id);
                    if (track && track.color !== colorObj.fill) {
                        track.color = colorObj.fill;
                        track.borderColor = colorObj.border;
                        changed = true;
                    }
                });
                if (changed) {
                    saveHistory("Change Track Color");
                    setupTrackPanel(); 
                    renderAll(); 
                }
            }
            modal.classList.remove('show');
            editingColorTrackId = null;
        });
        grid.appendChild(cell);
    });

    closeBtn.addEventListener('click', () => {
        modal.classList.remove('show');
        editingColorTrackId = null;
    });
}

function setupMidiLoadModal() {
    const modal = document.getElementById('midi-load-modal');
    const btnCancel = document.getElementById('btn-midi-cancel');
    const btnConfirm = document.getElementById('btn-midi-confirm');

    btnCancel.addEventListener('click', () => {
        modal.classList.remove('show');
        pendingMidiData = null;
    });

    btnConfirm.addEventListener('click', () => {
        if (!pendingMidiData) return;
        
        const trackMode = document.getElementById('midi-load-track-mode').value;
        const bpmMode = document.getElementById('midi-load-bpm-mode').value;
        if (trackMode === 'overwrite' && isProjectDirty() && !window.confirm('Loading this MIDI will replace the current project tracks. Continue and discard the unsaved changes?')) return;
        
        const treatChannel10AsDrum = document.getElementById('midi-ch10-drum')?.checked !== false;
        loadParsedMIDI(pendingMidiData, trackMode === 'append', bpmMode === 'use_midi', treatChannel10AsDrum);
        
        saveHistory("Load MIDI File");
        
        setupTrackPanel();
        renderAll();
        
        modal.classList.remove('show');
        pendingMidiData = null;
    });
}

export function setTool(toolName) {
    STATE.currentTool = toolName;
    ['draw', 'select', 'mute', 'delete'].forEach(name => {
        document.getElementById(`btn-${name}`)?.classList.toggle('active', name === toolName);
    });
    
    const gridCvs = document.getElementById('grid-canvas');
    if (toolName === 'draw') gridCvs.style.cursor = 'crosshair';
    else if (toolName === 'select') gridCvs.style.cursor = 'cell';
    else if (toolName === 'mute') gridCvs.style.cursor = 'not-allowed';
    else if (toolName === 'delete') gridCvs.style.cursor = 'url("data:image/svg+xml;utf8,<svg xmlns=\'http://www.w3.org/2000/svg\' width=\'16\' height=\'16\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'red\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'><path d=\'M20 20H7L3 16C2.5 15.5 2.5 14.5 3 14L13 4C13.5 3.5 14.5 3.5 15 4L20 9C20.5 9.5 20.5 10.5 20 11L11 20H20V20Z\'/><line x1=\'18\' y1=\'13\' x2=\'11\' y2=\'20\'/></svg>") 8 16, auto';
}