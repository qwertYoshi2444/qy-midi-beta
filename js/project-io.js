import { STATE, initHistory, addTrack, syncPitchBendViewState } from './state.js';
import { getPreferences } from './preferences.js';
import { loadReferenceAudio, updateMasterVolume, updateReferenceVolume, updateReferencePlaybackParams, stopReferenceAudio, stopAllSounds } from './audio-engine.js';

const PROJECT_FORMAT = 'QwertY MIDI Editor Project';
const PROJECT_VERSION = 1;
let projectName = 'Untitled';
let projectHandle = null;
let baselineFingerprint = null;
let renderCallbacks = { renderAll: () => {}, setupTrackPanel: () => {}, showToast: () => {} };

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function getReferenceAudioSignature(buffer) {
    if (!buffer) return null;
    const signature = [buffer.length, buffer.sampleRate, buffer.numberOfChannels];
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const samples = buffer.getChannelData(channel);
        const count = Math.min(64, samples.length);
        for (let index = 0; index < count; index++) {
            const sampleIndex = Math.floor((index / Math.max(1, count - 1)) * (samples.length - 1));
            signature.push(Math.round(samples[sampleIndex] * 100000));
        }
    }
    return signature;
}

export function getProjectStateData() {
    return {
        bpm: STATE.bpm,
        ppq: STATE.ppq,
        masterVolume: STATE.masterVolume,
        showSpectrogram: STATE.showSpectrogram,
        loopActive: STATE.loopActive,
        loopStart: STATE.loopStart,
        loopEnd: STATE.loopEnd,
        nextNoteId: STATE.nextNoteId,
        nextAutomationEventId: STATE.nextAutomationEventId,
        globalTranspose: STATE.globalTranspose,
        activeTrackId: STATE.activeTrackId,
        tracks: STATE.tracks.map(track => ({
            ...track,
            notes: (track.notes || []).map(note => {
                const { selected, ...persisted } = note;
                return persisted;
            }),
            panEvents: (track.panEvents || []).map(event => ({ ...event })),
            pitchBendEvents: (track.pitchBendEvents || []).map(event => ({ ...event }))
        })),
        referenceTrack: {
            isLoaded: Boolean(STATE.referenceTrack.isLoaded),
            fileName: STATE.referenceTrack.fileName || 'No File',
            isMuted: Boolean(STATE.referenceTrack.isMuted),
            isSoloed: Boolean(STATE.referenceTrack.isSoloed),
            volume: Number(STATE.referenceTrack.volume ?? 1),
            audioSignature: getReferenceAudioSignature(STATE.referenceTrack.buffer)
        },
        analyzerParams: (() => {
            const params = clone(STATE.analyzerParams || {});
            delete params.isAnalyzing;
            delete params.progress;
            return params;
        })()
    };
}

export function getProjectFingerprint() {
    const snapshot = getProjectStateData();
    // Selection, active track and display-only analyzer visibility are workspace state, not unsaved project edits.
    delete snapshot.activeTrackId;
    delete snapshot.showSpectrogram;
    return JSON.stringify(snapshot);
}

export function markProjectSaved(savedFingerprint = getProjectFingerprint()) {
    baselineFingerprint = savedFingerprint;
    // A user may continue editing while an asynchronous save is writing the file.
    // Only the captured snapshot is marked saved; later edits remain dirty.
    updateProjectStatus(getProjectFingerprint() !== baselineFingerprint);
}

export function isProjectDirty() {
    if (baselineFingerprint === null) return false;
    return getProjectFingerprint() !== baselineFingerprint;
}

function updateProjectStatus(dirty = isProjectDirty()) {
    const status = document.getElementById('project-status');
    if (!status) return;
    status.textContent = dirty ? '● Unsaved changes' : '● Saved';
    status.classList.toggle('dirty', dirty);
    status.title = dirty ? 'The current project has unsaved changes' : 'The current project is saved';
}

function audioBufferToWavBase64(audioBuffer) {
    if (!audioBuffer) return null;
    const channels = audioBuffer.numberOfChannels;
    const sampleRate = audioBuffer.sampleRate;
    const frames = audioBuffer.length;
    const bytesPerSample = 2;
    const dataSize = frames * channels * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);
    const writeText = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    writeText(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); writeText(8, 'WAVE');
    writeText(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, channels, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * bytesPerSample, true);
    view.setUint16(32, channels * bytesPerSample, true); view.setUint16(34, 16, true);
    writeText(36, 'data'); view.setUint32(40, dataSize, true);
    const channelData = Array.from({ length: channels }, (_, channel) => audioBuffer.getChannelData(channel));
    let offset = 44;
    for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < channels; channel++) {
            const sample = Math.max(-1, Math.min(1, channelData[channel][frame]));
            view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
            offset += 2;
        }
    }
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    return btoa(binary);
}

function arrayBufferToBase64(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    return btoa(binary);
}

function base64ToBlob(base64, mimeType = 'audio/wav') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mimeType });
}

export async function createProjectData(includeAudio = true) {
    const data = {
        format: PROJECT_FORMAT,
        version: PROJECT_VERSION,
        name: projectName,
        savedAt: new Date().toISOString(),
        state: getProjectStateData(),
        referenceAudio: null
    };
    if (includeAudio && STATE.referenceTrack.sourceFile?.arrayBuffer) {
        const sourceFile = STATE.referenceTrack.sourceFile;
        data.referenceAudio = {
            encoding: 'source-file-base64',
            mimeType: sourceFile.type || STATE.referenceTrack.sourceFileType || 'application/octet-stream',
            fileName: sourceFile.name || STATE.referenceTrack.fileName || 'reference-audio',
            data: arrayBufferToBase64(await sourceFile.arrayBuffer())
        };
    } else if (includeAudio && STATE.referenceTrack.buffer) {
        data.referenceAudio = {
            encoding: 'wav-base64',
            mimeType: 'audio/wav',
            fileName: STATE.referenceTrack.fileName || 'reference.wav',
            data: audioBufferToWavBase64(STATE.referenceTrack.buffer)
        };
    }
    return data;
}

function validateProjectData(data) {
    if (!data || data.format !== PROJECT_FORMAT || !Number.isInteger(data.version) || data.version > PROJECT_VERSION) {
        throw new Error('This file is not a supported QwertY MIDI Editor project.');
    }
    if (!data.state || !Array.isArray(data.state.tracks)) throw new Error('The project file is missing its track data.');
    if (data.version < 1) throw new Error('This project version is not supported.');
    return true;
}

export async function applyProjectData(data) {
    validateProjectData(data);
    window.dispatchEvent(new CustomEvent('qym:project-will-change'));
    const state = data.state;
    stopAllSounds();
    stopReferenceAudio();
    STATE.isPlaying = false;
    STATE.playheadTick = 0;
    STATE.controllerSelection = { active: false, startTick: 0, endTick: 0 };
    STATE.activeEditorSurface = 'canvas';
    const allowedKeys = [
        'bpm','ppq','masterVolume','showSpectrogram','loopActive','loopStart','loopEnd',
        'nextNoteId','nextAutomationEventId','globalTranspose','activeTrackId'
    ];
    allowedKeys.forEach(key => { if (state[key] !== undefined) STATE[key] = state[key]; });
    const preferences = getPreferences();
    STATE.playbackRate = preferences.playbackRate;
    STATE.controllerMode = preferences.controllerMode;
    STATE.snap = preferences.snap;
    STATE.lastDuration = preferences.defaultNoteDuration;
    const legacyMelodicChannels = [0,1,2,3,4,5,6,7,8,10,11,12,13,14,15];
    const legacyChannelAt = index => {
        const track = state.tracks[index];
        if (track.trackType === 'drum') return 9;
        const melodicIndex = state.tracks.slice(0, index).filter(item => item.trackType !== 'drum').length;
        return legacyMelodicChannels[melodicIndex % legacyMelodicChannels.length];
    };
    STATE.tracks = clone(state.tracks).map((track, index) => ({
        ...track,
        midiChannel: track.midiChannel !== null && track.midiChannel !== undefined && Number.isInteger(Number(track.midiChannel)) && Number(track.midiChannel) >= 0 && Number(track.midiChannel) <= 15 ? Number(track.midiChannel) : legacyChannelAt(index),
        swing: Math.max(0, Math.min(100, Number(track.swing) || 0)),
        swingDivision: [4, 8, 16, 32, 64].includes(Number(track.swingDivision)) ? Number(track.swingDivision) : 16,
        pitchBendViewRange: (() => { const raw = Number(track.pitchBendViewRange ?? 2); return Math.max(0.0625, Math.min(128, Number.isFinite(raw) && raw > 0 ? raw : 2)); })(),
        pitchBendViewCenter: (() => { const raw = Number(track.pitchBendViewCenter ?? 0); return Math.max(-128, Math.min(128, Number.isFinite(raw) ? raw : 0)); })(),
        notes: (track.notes || []).map(note => ({ selected: false, velocity: 100, ...note })),
        panEvents: (track.panEvents || []).map(event => ({ ...event })),
        pitchBendEvents: (track.pitchBendEvents || []).map(event => ({
            ...event,
            interpolation: event.interpolation === 'linear' ? 'linear' : 'step'
        }))
    }));
    STATE.tracks.forEach(track => {
        if (track.linkedTo != null) {
            const parent = STATE.tracks.find(item => item.id === track.linkedTo);
            if (parent) { track.midiChannel = parent.midiChannel; track.trackType = parent.trackType; }
        } else {
            track.trackType = Number(track.midiChannel) === 9 ? 'drum' : 'melodic';
        }
    });
    if (!STATE.tracks.some(track => track.id === STATE.activeTrackId)) STATE.activeTrackId = STATE.tracks[0]?.id ?? null;
    STATE.pitchBendViewTrackId = null;
    syncPitchBendViewState();
    STATE.selectedTrackIds = new Set(STATE.activeTrackId === null ? [] : [STATE.activeTrackId]);
    STATE.dyingNotes = [];
    STATE.referenceTrack = {
        isLoaded: false, buffer: null, fileName: 'No File', isMuted: false, isSoloed: false, volume: 1
    };
    if (state.referenceTrack) Object.assign(STATE.referenceTrack, state.referenceTrack, { isLoaded: false, buffer: null });
    STATE.analyzerParams = { ...STATE.analyzerParams, ...(state.analyzerParams || {}), isAnalyzing: false, progress: 0 };
    if (data.referenceAudio?.data) {
        const blob = base64ToBlob(data.referenceAudio.data, 'audio/wav');
        const mimeType = data.referenceAudio.mimeType || (data.referenceAudio.encoding === 'wav-base64' ? 'audio/wav' : 'application/octet-stream');
        const file = new File([blob], data.referenceAudio.fileName || state.referenceTrack?.fileName || 'reference-audio', { type: mimeType });
        await loadReferenceAudio(file);
        STATE.referenceTrack.isMuted = Boolean(state.referenceTrack?.isMuted);
        STATE.referenceTrack.isSoloed = Boolean(state.referenceTrack?.isSoloed);
        STATE.referenceTrack.volume = Number(state.referenceTrack?.volume ?? 1);
        updateReferenceVolume();
    }
    updateMasterVolume();
    updateReferencePlaybackParams();
    projectName = data.name || 'Untitled';
    return true;
}

function syncProjectControls() {
    const preferences = getPreferences();
    STATE.playbackRate = preferences.playbackRate;
    STATE.snap = preferences.snap;
    STATE.controllerMode = preferences.controllerMode;
    STATE.lastDuration = preferences.defaultNoteDuration;
    const playButton = document.getElementById('btn-play');
    if (playButton) {
        playButton.classList.remove('playing');
        playButton.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"></path></svg> <span id="label-play">Play</span>';
    }
    const recordButton = document.getElementById('btn-record');
    if (recordButton) {
        recordButton.classList.remove('recording');
        recordButton.setAttribute('aria-pressed', 'false');
    }
    ['btn-play', 'btn-rewind', 'btn-loop'].forEach(id => {
        const button = document.getElementById(id);
        if (button) button.disabled = false;
    });
    const bindings = {
        'bpm-input': STATE.bpm,
        'rate-input': preferences.playbackRate,
        'snap-select': preferences.snap,
        'transpose-input': STATE.globalTranspose,
        'master-vol-slider': Math.round(STATE.masterVolume * 100),
        'controller-mode': STATE.controllerMode,
        'btn-loop': STATE.loopActive,
        'btn-toggle-spectro': STATE.showSpectrogram
    };
    Object.entries(bindings).forEach(([id, value]) => {
        const element = document.getElementById(id);
        if (!element) return;
        if (id === 'btn-loop' || id === 'btn-toggle-spectro') element.classList.toggle('active', Boolean(value));
        else element.value = value;
    });
}

async function loadProjectFile(file, handle = null) {
    if (isProjectDirty() && !window.confirm('The current project has unsaved changes. Discard them and open another project?')) return false;
    try {
        const data = JSON.parse(await file.text());
        await applyProjectData(data);
        projectHandle = handle;
        projectName = data.name || file.name.replace(/\.qym$/i, '');
        syncProjectControls();
        initHistory();
        renderCallbacks.setupTrackPanel();
        renderCallbacks.setupRefTrackPanel?.();
        renderCallbacks.renderAll();
        markProjectSaved();
        renderCallbacks.showToast(`Opened ${projectName}`);
        window.dispatchEvent(new CustomEvent('qym:project-loaded'));
        return true;
    } catch (error) {
        console.error(error);
        window.alert(`Could not open project: ${error.message}`);
        return false;
    }
}

export async function openProject() {
    if (typeof window.showOpenFilePicker === 'function') {
        try {
            const handles = await window.showOpenFilePicker({
                multiple: false,
                types: [{ description: 'QwertY MIDI Editor Project', accept: { 'application/json': ['.qym', '.json'] } }]
            });
            if (!handles?.length) return false;
            const file = await handles[0].getFile();
            return await loadProjectFile(file, handles[0]);
        } catch (error) {
            if (error?.name === 'AbortError') return false;
            console.warn('Native project picker is unavailable; falling back to file input.', error);
        }
    }
    document.getElementById('hidden-project-input')?.click();
    return false;
}

export function initProjectIO(callbacks = {}) {
    renderCallbacks = { ...renderCallbacks, ...callbacks };
    markProjectSaved();
    const projectInput = document.getElementById('hidden-project-input');
    document.getElementById('menu-new-project')?.addEventListener('click', event => { event.preventDefault(); newProject(); });
    document.getElementById('menu-open-project')?.addEventListener('click', event => { event.preventDefault(); openProject(); });
    document.getElementById('menu-save-project')?.addEventListener('click', event => { event.preventDefault(); saveProject(false); });
    document.getElementById('menu-save-project-as')?.addEventListener('click', event => { event.preventDefault(); saveProject(true); });
    projectInput?.addEventListener('change', async event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) await loadProjectFile(file, null);
    });
    window.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            saveProject(event.shiftKey);
            return;
        }
    });
}

export async function saveProject(saveAs = false) {
    try {
        let handlePromise = null;
        if (projectHandle && !saveAs) {
            handlePromise = Promise.resolve(projectHandle);
        } else if (typeof window.showSaveFilePicker === 'function') {
            handlePromise = window.showSaveFilePicker({
                suggestedName: `${projectName || 'Untitled'}.qym`,
                types: [{ description: 'QwertY MIDI Editor Project', accept: { 'application/json': ['.qym'] } }]
            });
        }
        let downloadName = projectName || 'Untitled';
        if (!handlePromise && saveAs) {
            const requestedName = window.prompt('Project file name', downloadName);
            if (requestedName === null) return false;
            downloadName = requestedName.trim().replace(/\.qym$/i, '') || downloadName;
        }
        const savedFingerprint = getProjectFingerprint();
        const data = await createProjectData(true);
        if (handlePromise) {
            const handle = await handlePromise;
            projectHandle = handle;
            projectName = handle.name.replace(/\.qym$/i, '');
            data.name = projectName;
            const text = JSON.stringify(data);
            const writable = await handle.createWritable();
            await writable.write(new Blob([text], { type: 'application/json' }));
            await writable.close();
        } else {
            projectName = downloadName;
            data.name = downloadName;
            const text = JSON.stringify(data);
            const blob = new Blob([text], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `${downloadName}.qym`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
        }
        markProjectSaved(savedFingerprint);
        window.dispatchEvent(new CustomEvent('qym:project-saved'));
        if (isProjectDirty()) {
            window.dispatchEvent(new CustomEvent('qym:project-dirty-change', { detail: { dirty: true } }));
        }
        renderCallbacks.showToast(isProjectDirty() ? 'Snapshot saved · newer edits remain unsaved' : 'Project saved');
        return true;
    } catch (error) {
        if (error?.name === 'AbortError') return false;
        console.error(error);
        window.alert(`Could not save project: ${error.message}`);
        return false;
    }
}

export function newProject() {
    if (isProjectDirty() && !window.confirm('Discard the unsaved changes and create a new project?')) return false;
    window.dispatchEvent(new CustomEvent('qym:project-will-change'));
    stopAllSounds();
    STATE.isPlaying = false;
    stopReferenceAudio();
    STATE.tracks = [];
    addTrack();
    STATE.activeTrackId = STATE.tracks[0].id;
    STATE.selectedTrackIds = new Set([STATE.activeTrackId]);
    STATE.bpm = 120;
    STATE.ppq = 96;
    STATE.masterVolume = 1;
    STATE.playbackRate = getPreferences().playbackRate;
    STATE.loopActive = false;
    STATE.loopStart = 0;
    STATE.loopEnd = 1536;
    STATE.globalTranspose = 0;
    STATE.snap = getPreferences().snap;
    STATE.lastDuration = getPreferences().defaultNoteDuration;
    STATE.controllerMode = getPreferences().controllerMode;
    STATE.autoScroll = false;
    STATE.showSpectrogram = false;
    STATE.playheadTick = 0;
    STATE.controllerSelection = { active: false, startTick: 0, endTick: 0 };
    STATE.activeEditorSurface = 'canvas';
    STATE.scrollTick = 0;
    STATE.targetScrollTick = 0;
    STATE.scrollPitch = 84;
    STATE.targetScrollPitch = 84;
    STATE.nextNoteId = 1;
    STATE.nextAutomationEventId = 1;
    STATE.referenceTrack = { isLoaded:false, buffer:null, fileName:'No File', isMuted:false, isSoloed:false, volume:1 };
    STATE.analyzerParams = { gain:5, threshold:0.25, isolate:0.8, opacity:0.8, quality:'1.0', isAnalyzing:false, progress:0 };
    projectName = 'Untitled';
    projectHandle = null;
    syncProjectControls();
    initHistory();
    renderCallbacks.setupTrackPanel();
    renderCallbacks.setupRefTrackPanel?.();
    renderCallbacks.renderAll();
    markProjectSaved();
    window.dispatchEvent(new CustomEvent('qym:new-project'));
    renderCallbacks.showToast('New project');
    return true;
}

export function initUnsavedProtection() {
    markProjectSaved();
    window.addEventListener('beforeunload', event => {
        if (!isProjectDirty()) return;
        event.preventDefault();
        event.returnValue = '';
    });
    let lastState = getProjectFingerprint();
    setInterval(() => {
        const current = getProjectFingerprint();
        if (current !== lastState) {
            lastState = current;
            updateProjectStatus(current !== baselineFingerprint);
            window.dispatchEvent(new CustomEvent('qym:project-dirty-change', { detail: { dirty: current !== baselineFingerprint } }));
        }
    }, 650);
}

export function refreshProjectUI() {
    syncProjectControls();
    renderCallbacks.setupTrackPanel();
    renderCallbacks.setupRefTrackPanel?.();
    renderCallbacks.renderAll();
}

export function getProjectName() { return projectName; }
export function clearProjectFileHandle() { projectHandle = null; }
