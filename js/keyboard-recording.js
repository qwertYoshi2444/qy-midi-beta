import { STATE, saveHistory } from './state.js';
import { getPreferences } from './preferences.js';
import { initAudio, startKeyboardVoice, stopKeyboardVoice, stopAllKeyboardVoices, scheduleCountIn } from './audio-engine.js';
import { startPlayback, stopPlayback, getCurrentPlaybackTick } from './playback.js';

// Upper row: C4-G5. The physical O key is included between I and P.
const UPPER_WHITE_CODES = [
    'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY',
    'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight'
];
const UPPER_WHITE_PITCHES = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
const UPPER_BLACK_CODES = [
    'Digit2', 'Digit3', 'Digit5', 'Digit6', 'Digit7',
    'Digit9', 'Digit0', 'Equal', 'IntlYen', 'Backslash'
];
const UPPER_BLACK_PITCHES = [61, 63, 66, 68, 70, 73, 75, 78, 80, 80];
// The final Backslash entry is a US-layout alias for the JIS IntlYen position.
const LOWER_WHITE_CODES = [
    'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'
];
const LOWER_WHITE_PITCHES = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64];
const LOWER_BLACK_CODES = ['KeyS', 'KeyD', 'KeyG', 'KeyH', 'KeyJ', 'KeyL', 'Semicolon'];
const LOWER_BLACK_PITCHES = [49, 51, 54, 56, 58, 61, 63];

const KEY_PITCH = new Map();
[...UPPER_WHITE_CODES.map((code, index) => [code, UPPER_WHITE_PITCHES[index]]),
 ...UPPER_BLACK_CODES.map((code, index) => [code, UPPER_BLACK_PITCHES[index]]),
 ...LOWER_WHITE_CODES.map((code, index) => [code, LOWER_WHITE_PITCHES[index]]),
 ...LOWER_BLACK_CODES.map((code, index) => [code, LOWER_BLACK_PITCHES[index]])]
    .forEach(([code, pitch]) => {
        // Prefer the JIS-specific key code when both layout aliases are present.
        if (!KEY_PITCH.has(code)) KEY_PITCH.set(code, pitch);
    });

let callbacks = { renderAll: () => {}, showToast: () => {} };
let recordingTrackId = null;
let savedLoopState = false;
let recordedNoteCount = 0;
let isCountingIn = false;
let countInTimer = null;
let countInHandle = null;
const heldKeys = new Map();

function isEditableTarget(target) {
    return Boolean(target?.closest?.('input, textarea, select, [contenteditable="true"], #workspace-modal.show'));
}

function hasShortcutModifier(event) {
    return event.ctrlKey || event.altKey || event.metaKey || event.shiftKey;
}

function getMappedPitch(code) {
    return KEY_PITCH.get(code);
}

function updateRecordingUI(recording, countingIn = false) {
    STATE.isCountingIn = Boolean(countingIn);
    const recordButton = document.getElementById('btn-record');
    const playButton = document.getElementById('btn-play');
    const rewindButton = document.getElementById('btn-rewind');
    const loopButton = document.getElementById('btn-loop');
    const undoButton = document.getElementById('btn-undo');
    const redoButton = document.getElementById('btn-redo');
    const bpmInput = document.getElementById('bpm-input');
    const rateInput = document.getElementById('rate-input');

    recordButton?.classList.toggle('recording', recording);
    recordButton?.classList.toggle('counting-in', countingIn);
    recordButton?.setAttribute('aria-pressed', String(recording || countingIn));
    if (recordButton) recordButton.title = countingIn ? 'Cancel Recording Count-in' : recording ? 'Stop Recording' : 'Record Keyboard Input';
    [playButton, rewindButton, loopButton, undoButton, redoButton, bpmInput, rateInput].forEach(control => {
        if (control) control.disabled = recording || countingIn;
    });
    ['menu-edit-undo', 'menu-edit-redo'].forEach(id => {
        const item = document.getElementById(id);
        if (item) {
            item.setAttribute('aria-disabled', String(recording || countingIn));
            item.classList.toggle('disabled', recording || countingIn);
        }
    });
    if (loopButton) loopButton.classList.toggle('active', recording ? false : STATE.loopActive);
}

function finalizeHeldNote(keyCode, endTick) {
    const held = heldKeys.get(keyCode);
    if (!held) return;
    heldKeys.delete(keyCode);
    stopKeyboardVoice(keyCode);
    STATE.recordingPreviewNotes = (STATE.recordingPreviewNotes || []).filter(preview => preview.keyCode !== keyCode);

    if (!held.recording) return;
    const track = STATE.tracks.find(item => item.id === held.trackId);
    if (!track || track.linkedTo != null) return;

    const startTick = Math.max(0, Math.round(held.startTick));
    const finishTick = Math.max(startTick + 1, Math.round(endTick));
    track.notes.push({
        id: STATE.nextNoteId++,
        pitch: held.pitch,
        tick: startTick,
        duration: finishTick - startTick,
        velocity: held.velocity,
        selected: false,
        muted: false
    });
    track.notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
    recordedNoteCount++;
}

function releaseAllHeldKeys(endTick = getCurrentPlaybackTick()) {
    for (const code of Array.from(heldKeys.keys())) finalizeHeldNote(code, endTick);
    stopAllKeyboardVoices(false);
}

function cancelCountIn(showMessage = true) {
    if (!isCountingIn) return;
    isCountingIn = false;
    if (countInTimer !== null) clearTimeout(countInTimer);
    countInTimer = null;
    countInHandle?.cancel?.();
    countInHandle = null;
    recordingTrackId = null;
    recordedNoteCount = 0;
    STATE.recordingPreviewNotes = [];
    updateRecordingUI(false, false);
    if (showMessage) callbacks.showToast('Recording count-in cancelled');
}

function beginRecording() {
    if (!recordingTrackId) return;
    isCountingIn = false;
    countInTimer = null;
    countInHandle = null;
    STATE.loopActive = false;
    if (!STATE.isPlaying && !startPlayback()) {
        STATE.loopActive = savedLoopState;
        recordingTrackId = null;
        updateRecordingUI(false, false);
        callbacks.showToast('Audio could not be started');
        return;
    }

    STATE.isRecording = true;
    updateRecordingUI(true, false);
    callbacks.showToast('Keyboard recording started');
}

function startRecording() {
    if (STATE.isRecording || isCountingIn) return;
    const track = STATE.tracks.find(item => item.id === STATE.activeTrackId);
    if (!track) {
        callbacks.showToast('Select a track before recording');
        return;
    }
    if (track.linkedTo != null) {
        callbacks.showToast('Recording is unavailable on linked tracks. Select an independent track.');
        return;
    }

    initAudio();
    savedLoopState = Boolean(STATE.loopActive);
    recordingTrackId = track.id;
    recordedNoteCount = 0;
    STATE.recordingPreviewNotes = [];

    const preferences = getPreferences();
    if (!STATE.isPlaying && preferences.countInEnabled) {
        countInHandle = scheduleCountIn(STATE.bpm, 4);
        if (!countInHandle) {
            recordingTrackId = null;
            callbacks.showToast('Audio could not be started');
            return;
        }
        isCountingIn = true;
        updateRecordingUI(false, true);
        callbacks.showToast('Recording count-in');
        // AudioContext time and wall-clock time are both monotonic; use the scheduled
        // count duration so recording begins after the fourth beat's interval.
        const safeBpm = Math.max(10, Math.min(1000, Number(STATE.bpm) || 120));
        const beatMs = 60000 / safeBpm;
        countInTimer = setTimeout(beginRecording, Math.max(0, beatMs * 4 + 50));
        return;
    }

    beginRecording();
}

function stopRecording({ stopTransport = true } = {}) {
    if (isCountingIn) { cancelCountIn(); return; }
    if (!STATE.isRecording) return;
    releaseAllHeldKeys(getCurrentPlaybackTick());
    STATE.isRecording = false;
    STATE.recordingPreviewNotes = [];
    STATE.loopActive = savedLoopState;
    recordingTrackId = null;
    updateRecordingUI(false);

    if (stopTransport) stopPlayback(true);
    if (recordedNoteCount > 0) {
        saveHistory('Keyboard Recording');
        callbacks.renderAll();
        callbacks.showToast(`Recorded ${recordedNoteCount} note${recordedNoteCount === 1 ? '' : 's'}`);
    } else {
        callbacks.showToast('Recording stopped');
    }
    recordedNoteCount = 0;
}

function onKeyboardKeyDown(event) {
    const pitch = getMappedPitch(event.code);
    if (pitch === undefined || hasShortcutModifier(event) || isEditableTarget(event.target)) return;

    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || heldKeys.has(event.code)) return;

    const isRecording = STATE.isRecording;
    const trackId = isRecording ? recordingTrackId : STATE.activeTrackId;
    const velocity = getPreferences().defaultVelocity || 100;
    const startTick = isRecording ? getCurrentPlaybackTick() : 0;
    startKeyboardVoice(event.code, pitch, trackId, velocity);

    heldKeys.set(event.code, {
        pitch,
        trackId,
        velocity,
        startTick,
        recording: isRecording
    });
    if (isRecording) {
        STATE.recordingPreviewNotes.push({ keyCode: event.code, pitch, trackId, startTick, velocity });
    }
    callbacks.renderAll();
}

function onKeyboardKeyUp(event) {
    if (!heldKeys.has(event.code)) return;
    event.preventDefault();
    event.stopPropagation();
    finalizeHeldNote(event.code, STATE.isRecording ? getCurrentPlaybackTick() : 0);
    callbacks.renderAll();
}

function releaseOnFocusLoss() {
    if (isCountingIn) {
        cancelCountIn();
        return;
    }
    if (STATE.isRecording) {
        stopRecording();
        return;
    }
    if (heldKeys.size) {
        releaseAllHeldKeys(getCurrentPlaybackTick());
        callbacks.renderAll();
    }
}

export function initKeyboardRecording(options = {}) {
    callbacks = { ...callbacks, ...options };
    const recordButton = document.getElementById('btn-record');
    if (recordButton) recordButton.addEventListener('click', () => {
        if (STATE.isRecording || isCountingIn) stopRecording();
        else startRecording();
    });

    // Capture mapped key presses before editor shortcuts can consume them.
    window.addEventListener('keydown', onKeyboardKeyDown, true);
    window.addEventListener('keyup', onKeyboardKeyUp, true);
    window.addEventListener('blur', releaseOnFocusLoss);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) releaseOnFocusLoss();
    });
    const resetRecorderForProjectChange = () => {
        if (!STATE.isRecording && recordingTrackId === null && heldKeys.size === 0) return;
        // A newly loaded/created project owns its own loop setting. Do not restore
        // the previous project's temporary recording-time loop state here.
        if (isCountingIn) cancelCountIn(false);
        STATE.isRecording = false;
        STATE.recordingPreviewNotes = [];
        heldKeys.clear();
        stopAllKeyboardVoices(true);
        // Project replacement also stops the old transport and refreshes its UI.
        if (STATE.isPlaying) stopPlayback(true);
        recordingTrackId = null;
        recordedNoteCount = 0;
        savedLoopState = false;
        updateRecordingUI(false);
    };
    window.addEventListener('qym:project-will-change', resetRecorderForProjectChange);
    window.addEventListener('qym:project-loaded', resetRecorderForProjectChange);
    window.addEventListener('qym:new-project', resetRecorderForProjectChange);
}
