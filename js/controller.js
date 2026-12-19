import {
    STATE, saveHistory, getSelectedNotes, getTrackMidiChannel,
    getChannelAutomationEvents, getAutomationValueAtTick, getChannelPitchBendRange, ensureChannelPitchBendRange, getMelodicTrackCount, syncPitchBendViewState
} from './state.js';
import { xToTick, tickToX, snapTick } from './utils.js';
import { renderAll, startLerpAnimation } from './renderer.js';
import { setControllerHoverTarget } from './controller-renderer.js';
import { refreshActivePitchBends, stopAllSounds, startScheduler, stopReferenceAudio, playReferenceAudio } from './audio-engine.js';
import { syncPlaybackTime } from './playback.js';
import { updatePreference } from './preferences.js';

let canvas = null;
let rangeCanvas = null;
let dragState = null;
let rangeInteraction = null;
let rangeLongPressTimer = null;
let longPressTimer = null;
let longPressStart = null;
let interpolationMenu = null;
let interpolationMenuTarget = null;
let interpolationMenuDismissPointerId = null;
let lastInterpolationClick = null;
let controllerPanState = null;
let velocityEditMode = 'individual';
const activeControllerTouchPointers = new Map();
let controllerTouchGesture = null;
let controllerTouchSnapshot = null;
let controllerPinchState = null;

const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));
const currentTrack = () => STATE.tracks.find(track => track.id === STATE.activeTrackId);
const modeField = mode => mode === 'pan' ? 'panEvents' : 'pitchBendEvents';
const maxForMode = mode => (mode === 'pan' || mode === 'velocity') ? 127 : 16383;
const centerForMode = mode => mode === 'pan' ? 64 : 8192;

function getPitchBendViewRange(track = currentTrack(), target = false) {
    if (!track) return 2;
    syncPitchBendViewState();
    if (track.id === STATE.activeTrackId) {
        return target ? STATE.targetPitchBendViewRange : STATE.pitchBendViewRange;
    }
    const raw = Number(track.pitchBendViewRange ?? 2);
    return Math.max(0.0625, Math.min(128, Number.isFinite(raw) && raw > 0 ? raw : 2));
}

function getPitchBendViewCenter(track = currentTrack(), target = false) {
    if (!track) return 0;
    syncPitchBendViewState();
    if (track.id === STATE.activeTrackId) {
        return target ? STATE.targetPitchBendViewCenter : STATE.pitchBendViewCenter;
    }
    const raw = Number(track.pitchBendViewCenter ?? 0);
    return Math.max(-128, Math.min(128, Number.isFinite(raw) ? raw : 0));
}

function setPitchBendViewTarget(track, range, center) {
    if (!track || track.id !== STATE.activeTrackId) return;
    const safeRange = Math.max(0.0625, Math.min(128, Number(range) || 2));
    const safeCenter = Math.max(-128, Math.min(128, Number(center) || 0));
    track.pitchBendViewRange = safeRange;
    track.pitchBendViewCenter = safeCenter;
    STATE.targetPitchBendViewRange = safeRange;
    STATE.targetPitchBendViewCenter = safeCenter;
}

function pitchBendRawToSemitones(value, track = currentTrack()) {
    const midiRange = track ? getChannelPitchBendRange(getTrackMidiChannel(track)) : 2;
    if (!(midiRange > 0)) return 0;
    return ((Math.max(0, Math.min(16383, Number(value ?? 8192))) - 8192) / 8192) * midiRange;
}

function pitchBendSemitonesToRaw(semitones, track = currentTrack()) {
    const midiRange = track ? getChannelPitchBendRange(getTrackMidiChannel(track)) : 2;
    if (!(midiRange > 0)) return 8192;
    return Math.max(0, Math.min(16383, Math.round(8192 + (Number(semitones) / midiRange) * 8192)));
}

function getLaneValue(y, mode) {
    const height = canvas.height;
    const pad = 8;
    const ratio = Math.max(0, Math.min(1, (height - pad - y) / (height - pad * 2)));
    const raw = ratio * maxForMode(mode);
    const snap = Number(controllerSnapSelect ? controllerSnapSelect.value : controllerSnapDefaults[mode]);
    if (mode === 'pitchBend') {
        const track = currentTrack();
        const viewRange = getPitchBendViewRange(track);
        const viewCenter = getPitchBendViewCenter(track);
        const semitones = viewCenter + (ratio * 2 - 1) * viewRange;
        const snapped = snap > 0 ? Math.round(semitones / snap) * snap : semitones;
        // MIDI Pitch Bend is channel-wide. Raise its sensitivity as needed and
        // rescale existing raw points in state.js so their semitone values stay
        // unchanged before encoding the new point.
        ensureChannelPitchBendRange(getTrackMidiChannel(track), Math.abs(snapped));
        return pitchBendSemitonesToRaw(snapped, track);
    }
    if (mode === 'pan') {
        const signedPan = raw - 63.5;
        const snapped = Math.round(signedPan / Math.max(1, snap)) * Math.max(1, snap);
        return Math.max(0, Math.min(127, Math.round(64 + snapped)));
    }
    return clamp(Math.round(raw / Math.max(1, snap)) * Math.max(1, snap), 1, 127);
}


function laneValueToY(value, mode) {
    const height = canvas.height;
    const pad = 8;
    if (mode === 'pan') {
        const signedPan = Number(value) - 64; // CC10 center is displayed as 0.
        const halfRange = height / 2 - pad;
        return height / 2 - (signedPan / 64) * halfRange;
    }
    if (mode === 'pitchBend') {
        const semitones = pitchBendRawToSemitones(value);
        const viewRange = getPitchBendViewRange();
        const viewCenter = getPitchBendViewCenter();
        return height / 2 - ((semitones - viewCenter) / viewRange) * (height / 2 - pad);
    }
    return height - pad - (value / maxForMode(mode)) * (height - pad * 2);
}


function getAutomationHit(x, y, mode) {
    const channel = getTrackMidiChannel(STATE.activeTrackId);
    const events = getChannelAutomationEvents(channel, mode);
    let best = null;
    let bestDistance = Infinity;
    events.forEach(event => {
        const dx = tickToX(event.tick) - x;
        const dy = laneValueToY(event.value, mode) - y;
        const distance = Math.hypot(dx, dy);
        if (distance <= 10 && distance < bestDistance) {
            best = event;
            bestDistance = distance;
        }
    });
    return best;
}

function getVelocityHit(x, y) {
    const clickTick = xToTick(x);

    // Priority 1: edit all already-selected notes whose sounding interval
    // contains the clicked tick. Other selected notes remain selected but
    // are deliberately excluded from this edit operation.
    const selectedInInterval = STATE.notes.filter(note =>
        note.selected && clickTick >= note.tick && clickTick < note.tick + note.duration
    );
    if (selectedInInterval.length) {
        return { notes: selectedInInterval, preserveSelection: true, canEdit: true };
    }

    // Outside selected-note sounding intervals, X distance is the primary
    // ranking key. Y distance is consulted only when X distances are equal.
    const candidates = STATE.notes.map((note, index) => {
        const startX = tickToX(note.tick);
        const velocity = Number(note.velocity ?? 100);
        const noteY = laneValueToY(velocity, 'velocity');
        return {
            note,
            dx: Math.abs(startX - x),
            dy: Math.abs(noteY - y),
            index,
            tick: Number(note.tick),
            velocity
        };
    });

    if (!candidates.length) return null;
    candidates.sort((a, b) => {
        const xDelta = a.dx - b.dx;
        if (Math.abs(xDelta) > 1e-6) return xDelta;
        const yDelta = a.dy - b.dy;
        if (Math.abs(yDelta) > 1e-6) return yDelta;

        // Exact coordinate ties in a chord retain the existing highest-pitch rule.
        if (a.tick === b.tick && a.velocity === b.velocity) {
            const pitchDelta = Number(b.note.pitch ?? 0) - Number(a.note.pitch ?? 0);
            if (pitchDelta) return pitchDelta;
        }
        return b.index - a.index;
    });

    return { notes: [candidates[0].note], preserveSelection: false, canEdit: true };
}

function applyVelocityStroke(x1, y1, x2, y2) {
    if (!canvas) return false;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const vertical = Math.abs(dx) < 0.5;
    const tolerance = vertical ? 6 : 3;
    let changed = false;

    STATE.notes.forEach(note => {
        const noteX = tickToX(note.tick);
        let progress;
        if (vertical) {
            if (Math.abs(noteX - x2) > tolerance) return;
            progress = 1;
        } else {
            progress = (noteX - x1) / dx;
            const pixelTolerance = tolerance / Math.max(1, Math.abs(dx));
            if (progress < -pixelTolerance || progress > 1 + pixelTolerance) return;
            progress = Math.max(0, Math.min(1, progress));
        }
        const y = y1 + dy * progress;
        const value = clamp((canvas.height - 8 - y) / (canvas.height - 16) * 127, 1, 127);
        if (Number(note.velocity ?? 100) !== value) {
            note.velocity = value;
            changed = true;
        }
    });
    return changed;
}

function restoreVelocityStrokeBaseline(drag) {
    if (!drag?.originalVelocities) return;
    drag.originalVelocities.forEach((velocity, note) => { note.velocity = velocity; });
}

function hasVelocityStrokeChanges(drag) {
    if (!drag?.originalVelocities) return false;
    for (const [note, velocity] of drag.originalVelocities) {
        if (Number(note.velocity ?? 100) !== velocity) return true;
    }
    return false;
}

function getCanvasPoint(event, targetCanvas = canvas) {
    const rect = targetCanvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? targetCanvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? targetCanvas.height / rect.height : 1;
    return {
        x: (event.clientX - rect.left) * scaleX,
        y: (event.clientY - rect.top) * scaleY
    };
}

function createControllerTouchSnapshot(mode = STATE.controllerMode) {
    if (mode === 'velocity') {
        return {
            mode,
            noteValues: new Map(STATE.notes.map(note => [note, Number(note.velocity ?? 100)])),
            noteSelections: new Map(STATE.notes.map(note => [note, !!note.selected]))
        };
    }

    const track = currentTrack();
    if (!track) return { mode };
    const field = modeField(mode);
    const channel = getTrackMidiChannel(track);
    return {
        mode,
        field,
        tracks: STATE.tracks
            .filter(owner => getTrackMidiChannel(owner) === channel)
            .map(owner => ({
                owner,
                hadField: Array.isArray(owner[field]),
                events: (owner[field] || []).map(item => ({ ...item }))
            }))
    };
}

function restoreControllerTouchSnapshot(snapshot) {
    if (!snapshot) return;
    if (snapshot.mode === 'velocity') {
        snapshot.noteValues?.forEach((value, note) => { note.velocity = value; });
        snapshot.noteSelections?.forEach((selected, note) => { note.selected = selected; });
        return;
    }
    if (!snapshot.field || !snapshot.tracks) return;
    snapshot.tracks.forEach(({ owner, hadField, events }) => {
        if (hadField) owner[snapshot.field] = events.map(item => ({ ...item }));
        else delete owner[snapshot.field];
    });
}

function rollbackControllerTouchEditForPinch() {
    if (controllerTouchGesture !== 'editing') return;
    const snapshot = controllerTouchSnapshot;
    restoreControllerTouchSnapshot(snapshot);
    const pitchBendChanged = snapshot?.mode === 'pitchBend';
    dragState = null;
    clearLongPressTimer();
    controllerTouchSnapshot = null;
    if (pitchBendChanged) refreshActivePitchBends();
    setControllerHoverTarget(null);
    renderAll();
}

function getControllerPinchInfo() {
    const pointerIds = Array.from(activeControllerTouchPointers.keys()).slice(0, 2);
    if (pointerIds.length < 2) return null;
    const first = activeControllerTouchPointers.get(pointerIds[0]);
    const second = activeControllerTouchPointers.get(pointerIds[1]);
    if (!first || !second) return null;
    return {
        pointerIds,
        distX: Math.max(10, Math.abs(first.x - second.x)),
        distY: Math.max(10, Math.abs(first.y - second.y)),
        centerX: (first.x + second.x) / 2,
        centerY: (first.y + second.y) / 2
    };
}

function startControllerPinch() {
    const info = getControllerPinchInfo();
    controllerPinchState = info ? { pointerIds: info.pointerIds, info } : null;
}

function updateControllerPinch() {
    const current = getControllerPinchInfo();
    if (!current || !controllerPinchState) {
        startControllerPinch();
        return;
    }
    if (current.pointerIds.some((id, index) => id !== controllerPinchState.pointerIds[index])) {
        controllerPinchState = { pointerIds: current.pointerIds, info: current };
        return;
    }

    const previous = controllerPinchState.info;
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    const previousCenterX = (previous.centerX - rect.left) * scaleX;
    const currentCenterX = (current.centerX - rect.left) * scaleX;
    const oldZoomX = Math.max(0.05, Number(STATE.targetZoomX) || 1);

    if (previous.distX > 15 && current.distX > 15) {
        const anchoredTick = previousCenterX / oldZoomX + STATE.targetScrollTick;
        STATE.targetZoomX = Math.max(0.05, Math.min(10, oldZoomX * (current.distX / previous.distX)));
        STATE.targetScrollTick = Math.max(0, anchoredTick - currentCenterX / STATE.targetZoomX);
    } else {
        STATE.targetScrollTick = Math.max(0, STATE.targetScrollTick - (currentCenterX - previousCenterX) / oldZoomX);
    }

    if (STATE.controllerMode === 'pitchBend') {
        const track = currentTrack();
        if (track) {
            const halfHeight = Math.max(1, canvas.height / 2 - 8);
            const previousCenterY = (previous.centerY - rect.top) * scaleY;
            const currentCenterY = (current.centerY - rect.top) * scaleY;
            const oldRange = getPitchBendViewRange(track, true);
            const oldCenter = getPitchBendViewCenter(track, true);

            if (previous.distY > 15 && current.distY > 15) {
                const anchoredSemitone = oldCenter + ((canvas.height / 2 - previousCenterY) / halfHeight) * oldRange;
                const nextRange = Math.max(0.0625, Math.min(128, oldRange * (previous.distY / current.distY)));
                const nextCenter = anchoredSemitone - ((canvas.height / 2 - currentCenterY) / halfHeight) * nextRange;
                setPitchBendViewTarget(track, nextRange, nextCenter);
            } else {
                const nextCenter = oldCenter + ((currentCenterY - previousCenterY) / halfHeight) * oldRange;
                setPitchBendViewTarget(track, oldRange, nextCenter);
            }
        }
    }

    STATE.activeEditorSurface = 'controller';
    controllerPinchState = { pointerIds: current.pointerIds, info: current };
    startLerpAnimation();
}

function beginControllerTouchPointer(event) {
    activeControllerTouchPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try { canvas?.setPointerCapture?.(event.pointerId); } catch (_) {}

    if (controllerTouchGesture === 'pinching') return false;

    if (activeControllerTouchPointers.size >= 2) {
        rollbackControllerTouchEditForPinch();
        controllerTouchGesture = 'pinching';
        startControllerPinch();
        return false;
    }

    if (controllerTouchGesture === 'suppressed') return false;
    if (controllerTouchGesture === null) {
        controllerTouchGesture = 'editing';
        controllerTouchSnapshot = createControllerTouchSnapshot();
        return true;
    }
    return false;
}

function updateControllerTouchPointer(event) {
    const point = activeControllerTouchPointers.get(event.pointerId);
    if (!point) return false;
    point.x = event.clientX;
    point.y = event.clientY;
    if (controllerTouchGesture === 'pinching') {
        event.preventDefault();
        updateControllerPinch();
        return true;
    }
    return controllerTouchGesture === 'suppressed';
}

function finishControllerTouchPointer(event) {
    if (!activeControllerTouchPointers.has(event.pointerId)) return false;
    const gesture = controllerTouchGesture;
    activeControllerTouchPointers.delete(event.pointerId);

    if (gesture === 'pinching' || gesture === 'suppressed') {
        if (activeControllerTouchPointers.size >= 2) {
            controllerTouchGesture = 'pinching';
            startControllerPinch();
        } else if (activeControllerTouchPointers.size === 1) {
            // Never turn the remaining finger of a pinch into an edit gesture.
            controllerTouchGesture = 'suppressed';
            controllerPinchState = null;
        } else {
            controllerTouchGesture = null;
            controllerTouchSnapshot = null;
            controllerPinchState = null;
        }
        return true;
    }

    if (gesture === 'editing') {
        if (activeControllerTouchPointers.size === 0) {
            controllerTouchGesture = null;
            controllerTouchSnapshot = null;
        } else {
            controllerTouchGesture = 'suppressed';
            controllerTouchSnapshot = null;
        }
    }
    return false;
}

function clearLongPressTimer() {
    if (longPressTimer) clearTimeout(longPressTimer);
    longPressTimer = null;
    longPressStart = null;
}

function hideInterpolationMenu() {
    if (interpolationMenu) interpolationMenu.hidden = true;
    interpolationMenuTarget = null;
}

function openInterpolationMenu(hit, mode = 'pitchBend', clientX = 0, clientY = 0, { showDelete = false } = {}) {
    if (!interpolationMenu || !hit) return;
    const owner = STATE.tracks.find(track => track.id === hit.trackId);
    const field = modeField(mode);
    const event = owner?.[field]?.find(item => item.id === hit.id);
    if (!event) return;

    interpolationMenuTarget = { trackId: hit.trackId, eventId: hit.id, tick: event.tick, mode };
    const interpolationButtons = interpolationMenu.querySelectorAll('[data-interpolation]');
    interpolationButtons.forEach(button => {
        button.hidden = mode !== 'pitchBend';
        const selected = (event.interpolation === 'linear' ? 'linear' : 'step') === button.dataset.interpolation;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-checked', String(selected));
    });
    const separator = interpolationMenu.querySelector('[data-menu-separator]');
    if (separator) separator.hidden = mode !== 'pitchBend' || !showDelete;
    const deleteButton = interpolationMenu.querySelector('[data-automation-delete]');
    if (deleteButton) deleteButton.hidden = !showDelete;
    interpolationMenu.setAttribute('aria-label', mode === 'pan' ? 'Pan event actions' : 'Pitch Bend event actions');

    interpolationMenu.hidden = false;
    const rect = interpolationMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, clientX + 10));
    const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, clientY + 10));
    interpolationMenu.style.left = `${left}px`;
    interpolationMenu.style.top = `${top}px`;
}

function deleteAutomationPoint(target) {
    if (!target || !['pan', 'pitchBend'].includes(target.mode)) return false;
    const owner = STATE.tracks.find(track => track.id === target.trackId);
    const field = modeField(target.mode);
    const sourceEvent = owner?.[field]?.find(item => item.id === target.eventId);
    const tick = sourceEvent?.tick ?? target.tick;
    if (!owner || !Number.isFinite(Number(tick))) return false;

    const channel = getTrackMidiChannel(owner);
    let removed = false;
    STATE.tracks.forEach(track => {
        if (getTrackMidiChannel(track) !== channel) return;
        const events = track[field] || [];
        const remaining = events.filter(item => item.tick !== tick);
        if (remaining.length !== events.length) {
            track[field] = remaining;
            removed = true;
        }
    });

    if (!removed) return false;
    saveHistory(target.mode === 'pan' ? 'Delete Pan Event' : 'Delete Pitch Bend Event');
    if (target.mode === 'pitchBend') refreshActivePitchBends();
    setControllerHoverTarget(null);
    renderAll();
    return true;
}

function applyInterpolationMode(mode) {
    if (!interpolationMenuTarget) return;
    const owner = STATE.tracks.find(track => track.id === interpolationMenuTarget.trackId);
    const event = owner?.pitchBendEvents?.find(item => item.id === interpolationMenuTarget.eventId);
    if (!event) {
        hideInterpolationMenu();
        return;
    }
    const nextMode = mode === 'step' ? 'step' : 'linear';
    if ((event.interpolation === 'linear' ? 'linear' : 'step') !== nextMode) {
        event.interpolation = nextMode;
        saveHistory('Change Pitch Bend Interpolation');
        refreshActivePitchBends();
    }
    hideInterpolationMenu();
    renderAll();
}

function getSelectionTick(clientX, bypassSnap = false) {
    const rect = rangeCanvas.getBoundingClientRect();
    const safeClientX = Number.isFinite(clientX) ? clientX : rect.left;
    const scaleX = rect.width > 0 ? rangeCanvas.width / rect.width : 1;
    const x = (safeClientX - rect.left) * scaleX;
    const tick = snapTick(xToTick(x), bypassSnap);
    return Math.max(0, Number.isFinite(tick) ? tick : 0);
}

function seekControllerRangeToTick(tick, bypassSnap = false) {
    STATE.playheadTick = Math.max(0, snapTick(tick, bypassSnap));
    if (STATE.isPlaying) {
        syncPlaybackTime();
        stopAllSounds();
        stopReferenceAudio();
        startScheduler();
        playReferenceAudio(STATE.playheadTick);
    }
    renderAll();
}

function updateControllerRangeSelection(anchorTick, tick) {
    STATE.controllerSelection = {
        active: true,
        startTick: Math.min(anchorTick, tick),
        endTick: Math.max(anchorTick, tick)
    };
    renderAll();
}

function clearRangeLongPress() {
    if (rangeLongPressTimer) clearTimeout(rangeLongPressTimer);
    rangeLongPressTimer = null;
}

function onRangePointerDown(event) {
    if (rangeInteraction) return;
    if (event.button !== undefined && event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    hideInterpolationMenu();
    STATE.activeEditorSurface = 'controller';

    const tick = getSelectionTick(event.clientX, event.altKey);
    const isMiddle = event.button === 1;
    rangeInteraction = {
        kind: isMiddle ? 'selection' : 'scrub',
        pointerId: event.pointerId,
        pointerType: event.pointerType || 'mouse',
        anchorTick: tick,
        bypassSnap: !!event.altKey,
        startX: event.clientX,
        startY: event.clientY,
        previousSelection: { ...STATE.controllerSelection }
    };

    if (isMiddle) {
        updateControllerRangeSelection(tick, tick);
    } else {
        seekControllerRangeToTick(tick, event.altKey);
        if (event.pointerType === 'touch') {
            const pointerId = event.pointerId;
            rangeLongPressTimer = setTimeout(() => {
                if (!rangeInteraction || rangeInteraction.pointerId !== pointerId || rangeInteraction.kind !== 'scrub') return;
                rangeInteraction.kind = 'selection';
                rangeInteraction.anchorTick = getSelectionTick(rangeInteraction.startX, rangeInteraction.bypassSnap);
                updateControllerRangeSelection(rangeInteraction.anchorTick, rangeInteraction.anchorTick);
            }, 500);
        }
    }
    rangeCanvas.setPointerCapture?.(event.pointerId);
}

function onRangePointerMove(event) {
    if (!rangeInteraction || (rangeInteraction.pointerId !== undefined && event.pointerId !== rangeInteraction.pointerId)) return;
    const moved = Math.hypot(event.clientX - rangeInteraction.startX, event.clientY - rangeInteraction.startY);
    if (rangeInteraction.pointerType === 'touch' && rangeInteraction.kind === 'scrub' && moved > 8) {
        clearRangeLongPress();
    }

    const tick = getSelectionTick(event.clientX, rangeInteraction.bypassSnap || event.altKey);
    if (rangeInteraction.kind === 'selection') {
        updateControllerRangeSelection(rangeInteraction.anchorTick, tick);
    } else {
        seekControllerRangeToTick(tick, rangeInteraction.bypassSnap || event.altKey);
    }
}

function onRangePointerUp(event) {
    if (!rangeInteraction) return;
    if (rangeInteraction.pointerId !== undefined && event.pointerId !== rangeInteraction.pointerId) return;
    clearRangeLongPress();

    if (rangeInteraction.kind === 'selection') {
        const tick = getSelectionTick(event.clientX, rangeInteraction.bypassSnap || event.altKey);
        let startTick = Math.min(rangeInteraction.anchorTick, tick);
        let endTick = Math.max(rangeInteraction.anchorTick, tick);
        if (endTick <= startTick) endTick = startTick + Math.max(1, STATE.snap || 1);
        STATE.controllerSelection = { active: true, startTick, endTick };
        renderAll();
    }
    rangeInteraction = null;
}

function onRangePointerCancel(event) {
    if (!rangeInteraction || rangeInteraction.pointerId !== event.pointerId) return;
    clearRangeLongPress();
    STATE.controllerSelection = rangeInteraction.previousSelection || { active: false, startTick: 0, endTick: 0 };
    rangeInteraction = null;
    renderAll();
}

function onControllerWheel(event) {
    const track = currentTrack();
    if (!event.ctrlKey && STATE.controllerMode !== 'pitchBend') return;
    event.preventDefault();
    STATE.activeEditorSurface = 'controller';

    const { x, y } = getCanvasPoint(event);
    if (event.ctrlKey) {
        const targetTick = (x / Math.max(0.01, STATE.targetZoomX)) + STATE.targetScrollTick;
        STATE.targetZoomX *= event.deltaY > 0 ? 0.8 : 1.25;
        STATE.targetZoomX = Math.max(0.05, Math.min(10, STATE.targetZoomX));
        STATE.targetScrollTick = Math.max(0, targetTick - (x / STATE.targetZoomX));
        startLerpAnimation();
        return;
    }

    if (!track) return;
    syncPitchBendViewState();
    const direction = event.deltaY > 0 ? 1 : -1;
    const targetRange = getPitchBendViewRange(track, true);
    const targetCenter = getPitchBendViewCenter(track, true);
    const halfHeight = Math.max(1, canvas.height / 2 - 8);

    if (event.altKey) {
        const pointerRatio = (canvas.height / 2 - y) / halfHeight;
        const anchoredSemitone = targetCenter + pointerRatio * targetRange;
        const nextRange = Math.max(0.0625, Math.min(128, targetRange * (event.deltaY > 0 ? 1.1 : 0.9)));
        const nextCenter = anchoredSemitone - pointerRatio * nextRange;
        setPitchBendViewTarget(track, nextRange, nextCenter);
    } else {
        const nextCenter = targetCenter - direction * Math.max(0.1, targetRange * 0.12);
        setPitchBendViewTarget(track, targetRange, nextCenter);
    }
    startLerpAnimation();
}

function onRangeWheel(event) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    STATE.activeEditorSurface = 'controller';

    const { x } = getCanvasPoint(event, rangeCanvas);
    const targetTick = (x / Math.max(0.01, STATE.targetZoomX)) + STATE.targetScrollTick;
    STATE.targetZoomX *= event.deltaY > 0 ? 0.8 : 1.25;
    STATE.targetZoomX = Math.max(0.05, Math.min(10, STATE.targetZoomX));
    STATE.targetScrollTick = Math.max(0, targetTick - (x / STATE.targetZoomX));
    startLerpAnimation();
}

function putAutomationEvent(track, mode, tick, value, preferredEvent = null) {
    const channel = getTrackMidiChannel(track);
    const field = modeField(mode);
    STATE.tracks.forEach(owner => {
        if (getTrackMidiChannel(owner) === channel) {
            owner[field] = (owner[field] || []).filter(event => event.tick !== tick);
        }
    });
    const owner = preferredEvent
        ? STATE.tracks.find(t => t.id === preferredEvent.trackId) || track
        : track;
    if (!owner[field]) owner[field] = [];
    owner[field].push({ id: STATE.nextAutomationEventId++, tick, value, ...(mode === 'pitchBend' ? { interpolation: 'step' } : {}) });
    owner[field].sort((a, b) => a.tick - b.tick);
}

function updateAutomationEvent(eventId, trackId, mode, tick, value) {
    const field = modeField(mode);
    const owner = STATE.tracks.find(t => t.id === trackId);
    if (!owner) return;
    const event = (owner[field] || []).find(item => item.id === eventId);
    if (!event) return;
    const channel = getTrackMidiChannel(owner);
    const originalTick = event.tick;
    // Remove mirrored/imported duplicates from every track sharing this
    // channel, both at the old point and at the destination point.
    STATE.tracks.forEach(otherTrack => {
        if (getTrackMidiChannel(otherTrack) === channel) {
            otherTrack[field] = (otherTrack[field] || []).filter(item =>
                item.id === eventId || (item.tick !== originalTick && item.tick !== tick)
            );
        }
    });
    owner[field] = (owner[field] || []).filter(item => item.id === eventId || item.tick !== tick);
    event.tick = tick;
    event.value = value;
    owner[field].sort((a, b) => a.tick - b.tick);
}

function onPointerDown(event) {
    // A second touch must reach the gesture manager even while the first
    // pointer owns an active edit; it will roll that edit back before pinching.
    if (event.pointerType !== 'touch' && ((dragState && dragState.pointerId !== event.pointerId) || (controllerPanState && controllerPanState.pointerId !== event.pointerId))) return;

    // Dismissing an open interpolation menu must not fall through to point
    // creation, even when Pointer Capture retargets the same pointer to canvas.
    if (interpolationMenuDismissPointerId === event.pointerId) {
        interpolationMenuDismissPointerId = null;
        event.preventDefault();
        return;
    }
    if (interpolationMenu && !interpolationMenu.hidden) {
        event.preventDefault();
        return;
    }

    if (event.pointerType === 'touch') {
        event.preventDefault();
        if (!beginControllerTouchPointer(event)) return;
    }

    if (event.button === 1) {
        event.preventDefault();
        hideInterpolationMenu();
        STATE.activeEditorSurface = 'controller';
        const track = currentTrack();
        if (track) {
            syncPitchBendViewState();
            controllerPanState = {
                kind: 'scroll', pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY,
                trackId: track.id, startCenter: getPitchBendViewCenter(track, true), changed: false
            };
        } else {
            controllerPanState = { kind: 'scroll', pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY, changed: false };
        }
        canvas?.setPointerCapture?.(event.pointerId);
        return;
    }
    if (event.button !== undefined && event.button !== 0 && event.button !== 2) return;
    event.preventDefault();
    STATE.activeEditorSurface = 'controller';
    hideInterpolationMenu();
    clearLongPressTimer();
    const { x, y } = getCanvasPoint(event);
    const mode = STATE.controllerMode;
    const track = currentTrack();
    if (!track) return;
    if (track.linkedTo !== null) return;

    if (event.button === 2) {
        if (mode === 'velocity') return;
        const hit = getAutomationHit(x, y, mode);
        if (hit) deleteAutomationPoint({ ...hit, mode });
        return;
    }

    if (mode === 'velocity') {
        if (velocityEditMode === 'draw') {
            dragState = {
                kind: 'velocity-draw', pointerId: event.pointerId,
                startX: x, startY: y, lastX: x, lastY: y, changed: false,
                originalVelocities: new Map(STATE.notes.map(note => [note, Number(note.velocity ?? 100)]))
            };
            applyVelocityStroke(x, y, x, y);
            dragState.changed = hasVelocityStrokeChanges(dragState);
        } else {
            const hit = getVelocityHit(x, y);
            if (!hit) return;
            if (!hit.preserveSelection) {
                const targetSet = new Set(hit.notes);
                STATE.notes.forEach(note => {
                    note.selected = targetSet.has(note) || (event.shiftKey && note.selected);
                });
            }
            dragState = { kind: 'velocity', notes: hit.notes, startY: y, changed: false, canEdit: hit.canEdit, pointerId: event.pointerId };
        }
    } else {
        let hit = getAutomationHit(x, y, mode);
        if (hit) {
            setControllerHoverTarget(hit);
            dragState = { kind: mode, eventId: hit.id, trackId: hit.trackId, startX: x, startY: y, changed: false, pointerId: event.pointerId };
            if (event.pointerType === 'touch' && (mode === 'pitchBend' || mode === 'pan')) {
                longPressStart = { x: event.clientX, y: event.clientY, hit, pointerId: event.pointerId };
                longPressTimer = setTimeout(() => {
                    if (dragState?.pointerId === event.pointerId && dragState.kind === mode && !dragState.changed) {
                        const menuX = longPressStart?.x ?? event.clientX;
                        const menuY = longPressStart?.y ?? event.clientY;
                        dragState = null;
                        clearLongPressTimer();

                        // Release capture before showing the menu. Otherwise a
                        // later tap on a menu item can still be retargeted to
                        // this canvas and run the point-creation path.
                        try {
                            if (canvas?.hasPointerCapture?.(event.pointerId)) {
                                canvas.releasePointerCapture(event.pointerId);
                            }
                        } catch (_) {}
                        activeControllerTouchPointers.delete(event.pointerId);
                        if (activeControllerTouchPointers.size === 0) {
                            controllerTouchGesture = null;
                            controllerTouchSnapshot = null;
                            controllerPinchState = null;
                        }
                        openInterpolationMenu(hit, mode, menuX, menuY, { showDelete: true });
                        return;
                    }
                    clearLongPressTimer();
                }, 520);
            }
        } else {
            const rawTick = xToTick(x);
            const tick = Math.max(0, snapTick(rawTick, event.altKey));
            const value = getLaneValue(y, mode);
            putAutomationEvent(track, mode, tick, value);
            const created = (track[modeField(mode)] || []).find(item => item.tick === tick);
            if (created) {
                setControllerHoverTarget({ id: created.id, trackId: track.id });
                dragState = { kind: mode, eventId: created.id, trackId: track.id, startX: x, startY: y, changed: true, pointerId: event.pointerId };
                if (mode === 'pitchBend') refreshActivePitchBends();
            }
        }
    }
    if (dragState) {
        canvas.setPointerCapture?.(event.pointerId);
        renderAll();
    }
}

function onPointerMove(event) {
    if (event.pointerType === 'touch' && activeControllerTouchPointers.has(event.pointerId)) {
        if (updateControllerTouchPointer(event)) return;
    }
    if (controllerPanState && (controllerPanState.pointerId === undefined || event.pointerId === controllerPanState.pointerId)) {
        const dx = event.clientX - controllerPanState.lastX;
        const dy = event.clientY - controllerPanState.lastY;
        controllerPanState.lastX = event.clientX;
        controllerPanState.lastY = event.clientY;
        STATE.targetScrollTick = Math.max(0, STATE.targetScrollTick - dx / Math.max(0.01, STATE.targetZoomX));

        if (STATE.controllerMode === 'pitchBend') {
            const track = STATE.tracks.find(item => item.id === controllerPanState.trackId);
            if (track) {
                const rect = canvas.getBoundingClientRect();
                const scaledDy = rect.height > 0 ? dy * (canvas.height / rect.height) : dy;
                const halfHeight = Math.max(1, canvas.height / 2 - 8);
                const currentTargetRange = getPitchBendViewRange(track, true);
                const currentTargetCenter = getPitchBendViewCenter(track, true);
                const nextCenter = currentTargetCenter + (scaledDy / halfHeight) * currentTargetRange;
                if (Math.abs(nextCenter - currentTargetCenter) > 1e-7) {
                    setPitchBendViewTarget(track, currentTargetRange, nextCenter);
                    controllerPanState.changed = true;
                }
            }
        }
        startLerpAnimation();
        return;
    }
    if (dragState?.pointerId !== undefined && dragState.pointerId !== event.pointerId) return;
    const { x, y } = getCanvasPoint(event);
    if (longPressTimer && longPressStart && event.pointerId === longPressStart.pointerId) {
        const moved = Math.hypot(event.clientX - longPressStart.x, event.clientY - longPressStart.y);
        if (moved > 8) clearLongPressTimer();
    }
    if (!dragState) {
        if (event.pointerType === 'mouse' && STATE.controllerMode !== 'velocity') {
            const hit = getAutomationHit(x, y, STATE.controllerMode);
            if (setControllerHoverTarget(hit)) renderAll();
        }
        return;
    }

    if (dragState.kind === 'velocity-draw') {
        let changed = false;
        if (event.shiftKey) {
            // Rebuild the straight line from the stroke's original values so
            // moving its endpoint never leaves stale values from an older line.
            restoreVelocityStrokeBaseline(dragState);
            applyVelocityStroke(dragState.startX, dragState.startY, x, y);
            const nextChanged = hasVelocityStrokeChanges(dragState);
            changed = nextChanged !== dragState.changed || nextChanged;
            dragState.changed = nextChanged;
        } else {
            changed = applyVelocityStroke(dragState.lastX, dragState.lastY, x, y);
            dragState.changed = dragState.changed || changed;
        }
        dragState.lastX = x;
        dragState.lastY = y;
        if (changed) renderAll();
        return;
    }

    if (dragState.kind === 'velocity') {
        if (!dragState.canEdit) return;
        const value = clamp((canvas.height - 8 - y) / (canvas.height - 16) * 127, 1, 127);
        let changed = false;
        dragState.notes.forEach(note => {
            if (note.velocity !== value) {
                note.velocity = value;
                changed = true;
            }
        });
        if (changed) {
            dragState.changed = true;
            renderAll();
        }
    } else {
        const tick = Math.max(0, snapTick(xToTick(x), event.altKey));
        const value = getLaneValue(y, dragState.kind);
        const owner = STATE.tracks.find(t => t.id === dragState.trackId);
        const current = owner?.[modeField(dragState.kind)]?.find(item => item.id === dragState.eventId);
        if (current) {
            const hoverChanged = setControllerHoverTarget({ id: current.id, trackId: dragState.trackId });
            if (current.tick !== tick || current.value !== value) {
                updateAutomationEvent(dragState.eventId, dragState.trackId, dragState.kind, tick, value);
                dragState.changed = true;
                if (dragState.kind === 'pitchBend') refreshActivePitchBends();
                renderAll();
            } else if (hoverChanged) {
                renderAll();
            }
        }
    }
}

function onPointerUp(event) {
    if (controllerPanState && (controllerPanState.pointerId === undefined || event?.pointerId === controllerPanState.pointerId)) {
        const completedPan = controllerPanState;
        controllerPanState = null;
        if (completedPan.changed && STATE.controllerMode === 'pitchBend') saveHistory('Move Pitch Bend View');
        renderAll();
        return;
    }
    if (dragState?.pointerId !== undefined && event?.pointerId !== dragState.pointerId) return;
    const completedDrag = dragState;
    clearLongPressTimer();
    if (completedDrag?.changed) {
        const labels = { velocity: 'Edit Velocity', 'velocity-draw': 'Draw Velocity', pan: 'Edit Pan', pitchBend: 'Edit Pitch Bend' };
        saveHistory(labels[completedDrag.kind] || 'Edit Controller');
    }
    dragState = null;

    // Pointer-based double-click fallback, including devices that suppress the
    // native dblclick event after preventDefault() on pointerdown.
    if (completedDrag?.kind === 'pitchBend' && !completedDrag.changed && event?.pointerType !== 'touch') {
        const { x, y } = getCanvasPoint(event);
        const hit = getAutomationHit(x, y, 'pitchBend');
        if (hit) {
            const now = Date.now();
            const previous = lastInterpolationClick;
            if (previous && previous.id === hit.id && previous.trackId === hit.trackId && now - previous.time <= 420) {
                openInterpolationMenu(hit, 'pitchBend', event.clientX, event.clientY);
                lastInterpolationClick = null;
            } else {
                lastInterpolationClick = { id: hit.id, trackId: hit.trackId, time: now };
            }
        }
    }

    let hoverTarget = null;
    if (event?.pointerType === 'mouse' && STATE.controllerMode !== 'velocity') {
        const { x, y } = getCanvasPoint(event);
        hoverTarget = getAutomationHit(x, y, STATE.controllerMode);
    }
    if (setControllerHoverTarget(hoverTarget)) renderAll();
}

function onPointerCancel(event) {
    if (controllerPanState?.pointerId === event.pointerId) {
        if (STATE.controllerMode === 'pitchBend') {
            const track = STATE.tracks.find(item => item.id === controllerPanState.trackId);
            if (track) setPitchBendViewTarget(track, getPitchBendViewRange(track), controllerPanState.startCenter);
            startLerpAnimation();
        }
        controllerPanState = null;
        renderAll();
        return;
    }
    if (!dragState || (dragState.pointerId !== undefined && dragState.pointerId !== event.pointerId)) return;
    const completedDrag = dragState;
    clearLongPressTimer();
    dragState = null;
    if (completedDrag.changed) {
        const labels = { velocity: 'Edit Velocity', 'velocity-draw': 'Draw Velocity', pan: 'Edit Pan', pitchBend: 'Edit Pitch Bend' };
        saveHistory(labels[completedDrag.kind] || 'Edit Controller');
    }
    if (setControllerHoverTarget(null)) renderAll();
    else renderAll();
}

function handleControllerPointerEnd(event, cancelled = false) {
    const skipEditEnd = finishControllerTouchPointer(event);
    if (skipEditEnd) return;
    if (cancelled) onPointerCancel(event);
    else onPointerUp(event);
}

export function initControllerEvents(controllerCanvas, selectionCanvas = null) {
    canvas = controllerCanvas;
    rangeCanvas = selectionCanvas;
    if (canvas && !canvas.dataset.controllerBound) {
        canvas.dataset.controllerBound = '1';
        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('wheel', onControllerWheel, { passive: false });
        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerup', event => handleControllerPointerEnd(event, false));
        canvas.addEventListener('pointercancel', event => handleControllerPointerEnd(event, true));
        canvas.addEventListener('lostpointercapture', event => handleControllerPointerEnd(event, true));
        canvas.addEventListener('dblclick', event => {
            if (STATE.controllerMode !== 'pitchBend') return;
            const { x, y } = getCanvasPoint(event);
            const hit = getAutomationHit(x, y, 'pitchBend');
            if (hit) {
                event.preventDefault();
                openInterpolationMenu(hit, 'pitchBend', event.clientX, event.clientY);
            }
        });
        canvas.addEventListener('pointerleave', event => {
            if (!dragState && event.pointerType === 'mouse' && setControllerHoverTarget(null)) renderAll();
        });
        canvas.addEventListener('contextmenu', event => event.preventDefault());
    }
    if (rangeCanvas && !rangeCanvas.dataset.controllerRangeBound) {
        rangeCanvas.dataset.controllerRangeBound = '1';
        rangeCanvas.addEventListener('pointerdown', onRangePointerDown);
        rangeCanvas.addEventListener('pointermove', onRangePointerMove);
        rangeCanvas.addEventListener('pointerup', onRangePointerUp);
        rangeCanvas.addEventListener('pointercancel', onRangePointerCancel);
        rangeCanvas.addEventListener('lostpointercapture', onRangePointerCancel);
        rangeCanvas.addEventListener('wheel', onRangeWheel, { passive: false });
        rangeCanvas.addEventListener('contextmenu', event => event.preventDefault());
    }
}

function selectedNotesOnCurrentTrack() {
    return getSelectedNotes().filter(note => note && Number.isFinite(note.tick));
}

function openRandomizer(target) {
    const selected = selectedNotesOnCurrentTrack();
    if (!selected.length) {
        window.alert('先にノートを選択してください。');
        return;
    }
    if (currentTrack()?.linkedTo !== null) {
        window.alert('リンクトラックではコントローラーを編集できません。');
        return;
    }
    const modal = document.getElementById('controller-randomizer-modal');
    const targetInput = document.getElementById('randomizer-target');
    const baseInput = document.getElementById('randomizer-base');
    const spreadInput = document.getElementById('randomizer-spread');
    const modeInput = document.getElementById('randomizer-operation');
    targetInput.value = target;
    modeInput.value = 'set';
    baseInput.disabled = false;
    const fallback = target === 'velocity' ? 100 : 64;
    const values = target === 'velocity'
        ? selected.map(note => Number(note.velocity ?? 100))
        : [getAutomationValueAtTick(getTrackMidiChannel(STATE.activeTrackId), 'pan', Math.min(...selected.map(n => n.tick)))];
    baseInput.min = target === 'velocity' ? '1' : '0';
    baseInput.max = '127';
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    baseInput.value = clamp(Number.isFinite(average) ? average : fallback, target === 'velocity' ? 1 : 0, 127);
    spreadInput.min = '0';
    spreadInput.max = '127';
    spreadInput.value = target === 'velocity' ? '20' : '20';
    document.getElementById('randomizer-target-label').textContent = target === 'velocity' ? 'Velocity' : 'Pan (CC10)';
    modal.classList.add('show');
    baseInput.focus();
}

function runRandomizer() {
    const target = document.getElementById('randomizer-target').value;
    const operation = document.getElementById('randomizer-operation').value;
    const base = clamp(document.getElementById('randomizer-base').value, 0, 127);
    const spread = clamp(document.getElementById('randomizer-spread').value, 0, 127);
    const selected = selectedNotesOnCurrentTrack();
    if (!selected.length || currentTrack()?.linkedTo !== null) return;

    if (target === 'velocity') {
        selected.forEach(note => {
            const current = clamp(note.velocity ?? 100, 1, 127);
            const center = operation === 'add' ? current : base;
            note.velocity = clamp(center + Math.floor(Math.random() * (spread * 2 + 1)) - spread, 1, 127);
        });
        saveHistory('Randomize Velocity');
    } else {
        const grouped = new Map();
        selected.forEach(note => {
            const track = currentTrack();
            const channel = getTrackMidiChannel(track);
            const key = `${channel}:${note.tick}`;
            if (!grouped.has(key)) grouped.set(key, { channel, tick: note.tick, track, notes: [] });
            grouped.get(key).notes.push(note);
        });
        const track = currentTrack();
        const byChannel = new Map();
        grouped.forEach(group => {
            if (!byChannel.has(group.channel)) byChannel.set(group.channel, []);
            byChannel.get(group.channel).push(group);
        });
        byChannel.forEach(groups => {
            groups.sort((a, b) => a.tick - b.tick);
            groups.forEach(group => {
                const current = getAutomationValueAtTick(group.channel, 'pan', group.tick);
                const center = operation === 'add' ? current : base;
                const value = clamp(center + Math.floor(Math.random() * (spread * 2 + 1)) - spread, 0, 127);
                // One CC10 event per channel/tick. Replace an existing event on any track sharing the channel.
                STATE.tracks.forEach(owner => {
                    if (getTrackMidiChannel(owner) === group.channel) {
                        owner.panEvents = (owner.panEvents || []).filter(event => event.tick !== group.tick);
                    }
                });
                if (!track.panEvents) track.panEvents = [];
                track.panEvents.push({ id: STATE.nextAutomationEventId++, tick: group.tick, value });
                track.panEvents.sort((a, b) => a.tick - b.tick);
            });
        });
        saveHistory('Randomize Pan');
    }
    document.getElementById('controller-randomizer-modal').classList.remove('show');
    renderAll();
}

let controllerModeSelect = null;
let velocityEditModeSelect = null;
let velocityEditModeWrap = null;
let controllerSnapSelect = null;
const controllerSnapDefaults = { velocity: 1, pan: 1, pitchBend: 0.1 };
const controllerSnapValues = { velocity: [1, 5, 10, 32], pan: [1, 5, 10, 32], pitchBend: [0, 0.1, 1] };
let controllerRandomizeButton = null;

export function refreshControllerUI() {
    const mode = STATE.controllerMode;
    if (mode === 'velocity') setControllerHoverTarget(null);
    if (controllerModeSelect && controllerModeSelect.value !== mode) controllerModeSelect.value = mode;
    if (controllerRandomizeButton) {
        controllerRandomizeButton.disabled = mode === 'pitchBend';
        controllerRandomizeButton.title = mode === 'pitchBend' ? 'Pitch Bend randomizer is not included' : 'Randomize selected notes';
    }
    if (velocityEditModeWrap) velocityEditModeWrap.hidden = mode !== 'velocity';
    if (controllerSnapSelect) {
        const options = controllerSnapValues[mode] || controllerSnapValues.velocity;
        const current = controllerSnapDefaults[mode];
        controllerSnapSelect.replaceChildren(...options.map(value => {
            const option = document.createElement('option');
            option.value = String(value);
            option.textContent = mode === 'pitchBend'
                ? ({ 0: 'none', 0.1: '1/10', 1: '1' }[Number(value)] ?? `${Number(value)} st`)
                : String(value);
            return option;
        }));
        controllerSnapSelect.value = String(options.includes(current) ? current : options[0]);
        controllerSnapSelect.setAttribute('aria-label', `${mode} vertical snap`);
    }

}

export function setupControllerUI() {
    controllerModeSelect = document.getElementById('controller-mode');
    velocityEditModeSelect = document.getElementById('velocity-edit-mode');
    velocityEditModeWrap = document.getElementById('velocity-edit-mode-wrap');
    controllerSnapSelect = document.getElementById('controller-value-snap');
    controllerRandomizeButton = document.getElementById('btn-controller-randomize');
    const modal = document.getElementById('controller-randomizer-modal');
    interpolationMenu = document.getElementById('pitch-bend-interpolation-menu');
    interpolationMenu?.addEventListener('pointerdown', event => event.stopPropagation());
    interpolationMenu?.querySelectorAll('[data-interpolation]').forEach(button => {
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            applyInterpolationMode(button.dataset.interpolation);
        });
    });
    interpolationMenu?.querySelector('[data-automation-delete]')?.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        deleteAutomationPoint(interpolationMenuTarget);
        hideInterpolationMenu();
    });
    document.addEventListener('pointerdown', event => {
        if (!interpolationMenu || interpolationMenu.hidden || interpolationMenu.contains(event.target)) return;
        // Pointer capture can temporarily retarget a menu tap to the canvas.
        // Use the physical coordinates as a fallback so a menu-item tap is not
        // mistaken for an outside tap.
        const rect = interpolationMenu.getBoundingClientRect();
        const isInsideMenu = event.clientX >= rect.left && event.clientX <= rect.right
            && event.clientY >= rect.top && event.clientY <= rect.bottom;
        if (!isInsideMenu) {
            if (canvas?.contains(event.target)) interpolationMenuDismissPointerId = event.pointerId;
            hideInterpolationMenu();
        }
    }, true);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && interpolationMenu && !interpolationMenu.hidden) {
            hideInterpolationMenu();
        }
    });

    if (controllerModeSelect) {
        controllerModeSelect.value = STATE.controllerMode;
        controllerModeSelect.addEventListener('pointerdown', () => { STATE.activeEditorSurface = 'controller'; });
        controllerModeSelect.addEventListener('change', event => {
            STATE.activeEditorSurface = 'controller';
            STATE.controllerMode = event.target.value;
            updatePreference('controllerMode', STATE.controllerMode);
            refreshControllerUI();
            renderAll();
        });
    }

    controllerSnapSelect?.addEventListener('change', event => {
        const mode = STATE.controllerMode;
        const value = Number(event.target.value);
        if (Number.isFinite(value)) controllerSnapDefaults[mode] = value;
    });

    velocityEditModeSelect?.addEventListener('change', event => {
        velocityEditMode = event.target.value === 'draw' ? 'draw' : 'individual';
        refreshControllerUI();
        renderAll();
    });

    refreshControllerUI();
    controllerRandomizeButton?.addEventListener('click', () => {
        if (STATE.controllerMode === 'velocity' || STATE.controllerMode === 'pan') openRandomizer(STATE.controllerMode);
    });
    document.getElementById('btn-randomizer-cancel')?.addEventListener('click', () => modal.classList.remove('show'));
    document.getElementById('btn-randomizer-apply')?.addEventListener('click', runRandomizer);
    const operationSelect = document.getElementById('randomizer-operation');
    const baseInput = document.getElementById('randomizer-base');
    operationSelect?.addEventListener('change', () => {
        if (baseInput) baseInput.disabled = operationSelect.value === 'add';
    });
    document.getElementById('randomizer-target')?.addEventListener('change', event => {
        document.getElementById('randomizer-target-label').textContent = event.target.value === 'velocity' ? 'Velocity' : 'Pan (CC10)';
    });
}
