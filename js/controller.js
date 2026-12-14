import {
    STATE, saveHistory, getSelectedNotes, getTrackMidiChannel,
    getChannelAutomationEvents, getAutomationValueAtTick, getChannelPitchBendRange, getMelodicTrackCount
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
let lastInterpolationClick = null;
let controllerPanState = null;

const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));
const currentTrack = () => STATE.tracks.find(track => track.id === STATE.activeTrackId);
const modeField = mode => mode === 'pan' ? 'panEvents' : 'pitchBendEvents';
const maxForMode = mode => (mode === 'pan' || mode === 'velocity') ? 127 : 16383;
const centerForMode = mode => mode === 'pan' ? 64 : 8192;

function getLaneValue(y, mode) {
    const height = canvas.height;
    const pad = 8;
    const ratio = Math.max(0, Math.min(1, (height - pad - y) / (height - pad * 2)));
    const raw = ratio * maxForMode(mode);
    const snap = Number(controllerSnapSelect ? controllerSnapSelect.value : controllerSnapDefaults[mode]);
    if (mode === 'pitchBend') {
        const track = currentTrack();
        const range = track ? getChannelPitchBendRange(getTrackMidiChannel(track)) : 2;
        const semitones = ((raw - 8192) / 8192) * range;
        const snapped = snap > 0 ? Math.round(semitones / snap) * snap : semitones;
        return Math.max(0, Math.min(16383, Math.round(8192 + (snapped / Math.max(0.001, range)) * 8192)));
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

    // Priority 2: find the closest note using both onset time (X) and
    // Velocity (Y). Compare the actual canvas coordinates so zoom and lane
    // dimensions are reflected in the hit ranking.
    const candidates = STATE.notes.map((note, index) => {
        const startX = tickToX(note.tick);
        const velocity = Number(note.velocity ?? 100);
        const noteY = laneValueToY(velocity, 'velocity');
        return {
            note,
            distance: Math.hypot(startX - x, noteY - y),
            index,
            tick: Number(note.tick),
            velocity
        };
    });

    if (!candidates.length) return null;
    candidates.sort((a, b) => {
        const distanceDelta = a.distance - b.distance;
        if (Math.abs(distanceDelta) > 1e-6) return distanceDelta;

        // Priority 3: if the plotted points coincide (same onset and
        // velocity), choose the highest pitch in the chord.
        if (a.tick === b.tick && a.velocity === b.velocity) {
            const pitchDelta = Number(b.note.pitch ?? 0) - Number(a.note.pitch ?? 0);
            if (pitchDelta) return pitchDelta;
        }
        return b.index - a.index;
    });

    return { notes: [candidates[0].note], preserveSelection: false, canEdit: true };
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

function clearLongPressTimer() {
    if (longPressTimer) clearTimeout(longPressTimer);
    longPressTimer = null;
    longPressStart = null;
}

function hideInterpolationMenu() {
    if (interpolationMenu) interpolationMenu.hidden = true;
    interpolationMenuTarget = null;
}

function openInterpolationMenu(hit, clientX, clientY) {
    if (!interpolationMenu || !hit) return;
    const owner = STATE.tracks.find(track => track.id === hit.trackId);
    const event = owner?.pitchBendEvents?.find(item => item.id === hit.id);
    if (!event) return;

    interpolationMenuTarget = { trackId: hit.trackId, eventId: hit.id };
    interpolationMenu.querySelectorAll('[data-interpolation]').forEach(button => {
        const selected = (event.interpolation || 'linear') === button.dataset.interpolation;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-checked', String(selected));
    });

    interpolationMenu.hidden = false;
    const rect = interpolationMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, clientX + 10));
    const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, clientY + 10));
    interpolationMenu.style.left = `${left}px`;
    interpolationMenu.style.top = `${top}px`;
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
    if ((event.interpolation || 'linear') !== nextMode) {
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
        startY: event.clientY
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
    owner[field].push({ id: STATE.nextAutomationEventId++, tick, value, ...(mode === 'pitchBend' ? { interpolation: 'linear' } : {}) });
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
    if (event.button === 1) {
        event.preventDefault();
        hideInterpolationMenu();
        STATE.activeEditorSurface = 'controller';
        controllerPanState = { pointerId: event.pointerId, lastX: event.clientX };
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
        if (hit) {
            const owner = STATE.tracks.find(t => t.id === hit.trackId);
            if (owner) {
                const channel = getTrackMidiChannel(owner);
                const field = modeField(mode);
                STATE.tracks.forEach(track => {
                    if (getTrackMidiChannel(track) === channel) {
                        track[field] = (track[field] || []).filter(item => item.tick !== hit.tick);
                    }
                });
                saveHistory(mode === 'pan' ? 'Delete Pan Event' : 'Delete Pitch Bend Event');
                if (mode === 'pitchBend') refreshActivePitchBends();
                setControllerHoverTarget(null);
                renderAll();
            }
        }
        return;
    }

    if (mode === 'velocity') {
        const hit = getVelocityHit(x, y);
        if (!hit) return;
        if (!hit.preserveSelection) {
            const targetSet = new Set(hit.notes);
            STATE.notes.forEach(note => {
                note.selected = targetSet.has(note) || (event.shiftKey && note.selected);
            });
        }
        dragState = { kind: 'velocity', notes: hit.notes, startY: y, changed: false, canEdit: hit.canEdit };
    } else {
        let hit = getAutomationHit(x, y, mode);
        if (hit) {
            setControllerHoverTarget(hit);
            dragState = { kind: mode, eventId: hit.id, trackId: hit.trackId, startX: x, startY: y, changed: false };
            if (mode === 'pitchBend') {
                longPressStart = { x: event.clientX, y: event.clientY, hit };
                longPressTimer = setTimeout(() => {
                    if (dragState && dragState.kind === 'pitchBend' && !dragState.changed) {
                        dragState = null;
                        openInterpolationMenu(hit, longPressStart?.x ?? event.clientX, longPressStart?.y ?? event.clientY);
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
                dragState = { kind: mode, eventId: created.id, trackId: track.id, startX: x, startY: y, changed: true };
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
    if (controllerPanState && (controllerPanState.pointerId === undefined || event.pointerId === controllerPanState.pointerId)) {
        const dx = event.clientX - controllerPanState.lastX;
        controllerPanState.lastX = event.clientX;
        STATE.targetScrollTick = Math.max(0, STATE.targetScrollTick - dx / Math.max(0.01, STATE.targetZoomX));
        startLerpAnimation();
        return;
    }
    const { x, y } = getCanvasPoint(event);
    if (longPressTimer && longPressStart) {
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
        controllerPanState = null;
        return;
    }
    const completedDrag = dragState;
    clearLongPressTimer();
    if (completedDrag?.changed) {
        const labels = { velocity: 'Edit Velocity', pan: 'Edit Pan', pitchBend: 'Edit Pitch Bend' };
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
                openInterpolationMenu(hit, event.clientX, event.clientY);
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

export function initControllerEvents(controllerCanvas, selectionCanvas = null) {
    canvas = controllerCanvas;
    rangeCanvas = selectionCanvas;
    if (canvas && !canvas.dataset.controllerBound) {
        canvas.dataset.controllerBound = '1';
        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerup', onPointerUp);
        canvas.addEventListener('pointercancel', onPointerUp);
        canvas.addEventListener('dblclick', event => {
            if (STATE.controllerMode !== 'pitchBend') return;
            const { x, y } = getCanvasPoint(event);
            const hit = getAutomationHit(x, y, 'pitchBend');
            if (hit) {
                event.preventDefault();
                openInterpolationMenu(hit, event.clientX, event.clientY);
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
        rangeCanvas.addEventListener('pointercancel', onRangePointerUp);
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
let pitchBendRangeSelect = null;
let pitchBendRangeWrap = null;
let controllerSnapSelect = null;
const controllerSnapDefaults = { velocity: 1, pan: 1, pitchBend: 0.1 };
const controllerSnapValues = { velocity: [1, 5, 10, 32], pan: [1, 5, 10, 32], pitchBend: [0, 0.1, 1] };
let controllerRandomizeButton = null;
let controllerHelp = null;

export function refreshControllerUI() {
    const mode = STATE.controllerMode;
    if (mode === 'velocity') setControllerHoverTarget(null);
    if (controllerModeSelect && controllerModeSelect.value !== mode) controllerModeSelect.value = mode;
    if (controllerHelp) {
        controllerHelp.textContent = mode === 'velocity'
            ? 'Velocity scale · Range bar: click to seek, middle-drag to select, Ctrl+wheel to zoom'
            : mode === 'pan'
                ? 'Pan scale · CC10 is channel-wide · Range bar: click to seek, middle-drag to select'
                : 'Pitch Bend · double-click / hold a point for Linear or Step · Range bar: click to seek, middle-drag to select';
    }
    if (controllerRandomizeButton) {
        controllerRandomizeButton.disabled = mode === 'pitchBend';
        controllerRandomizeButton.title = mode === 'pitchBend' ? 'Pitch Bend randomizer is not included' : 'Randomize selected notes';
    }
    if (pitchBendRangeWrap) pitchBendRangeWrap.hidden = mode !== 'pitchBend';
    if (controllerSnapSelect) {
        const options = controllerSnapValues[mode] || controllerSnapValues.velocity;
        const current = controllerSnapDefaults[mode];
        controllerSnapSelect.replaceChildren(...options.map(value => {
            const option = document.createElement('option');
            option.value = String(value);
            option.textContent = mode === 'pitchBend' ? `${Number(value).toFixed(1)} st` : String(value);
            return option;
        }));
        controllerSnapSelect.value = String(options.includes(current) ? current : options[0]);
        controllerSnapSelect.setAttribute('aria-label', `${mode} vertical snap`);
    }

    const track = currentTrack();
    if (pitchBendRangeSelect) {
        const range = track ? getChannelPitchBendRange(getTrackMidiChannel(track)) : 2;
        const standardRanges = [1, 2, 12, 24];
        if (!standardRanges.some(value => Math.abs(value - range) < 1e-9)) standardRanges.push(range);
        standardRanges.sort((a, b) => a - b);
        pitchBendRangeSelect.replaceChildren(...standardRanges.map(value => {
            const option = document.createElement('option');
            option.value = String(value);
            option.textContent = `±${value} semitone${value === 1 ? '' : 's'}`;
            return option;
        }));
        pitchBendRangeSelect.value = String(range);
        pitchBendRangeSelect.disabled = !track || track.linkedTo !== null;
        pitchBendRangeSelect.title = !track
            ? 'No active track'
            : track.linkedTo !== null
                ? 'Pitch Bend range cannot be edited on a linked track'
                : 'Pitch Bend range for this MIDI channel';
    }
}

export function setupControllerUI() {
    controllerModeSelect = document.getElementById('controller-mode');
    pitchBendRangeSelect = document.getElementById('pitch-bend-range');
    pitchBendRangeWrap = document.getElementById('pitch-bend-range-wrap');
    controllerSnapSelect = document.getElementById('controller-value-snap');
    controllerRandomizeButton = document.getElementById('btn-controller-randomize');
    const modal = document.getElementById('controller-randomizer-modal');
    controllerHelp = document.getElementById('controller-help');
    interpolationMenu = document.getElementById('pitch-bend-interpolation-menu');
    interpolationMenu?.querySelectorAll('[data-interpolation]').forEach(button => {
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            applyInterpolationMode(button.dataset.interpolation);
        });
    });
    document.addEventListener('pointerdown', event => {
        if (interpolationMenu && !interpolationMenu.hidden && !interpolationMenu.contains(event.target)) {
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

    pitchBendRangeSelect?.addEventListener('change', event => {
        const track = currentTrack();
        if (!track || track.linkedTo !== null) {
            refreshControllerUI();
            return;
        }

        const channel = getTrackMidiChannel(track);
        const oldRange = getChannelPitchBendRange(channel);
        const nextRange = Math.max(0, Math.min(24, Number(event.target.value)));
        if (!Number.isFinite(nextRange) || Math.abs(oldRange - nextRange) < 1e-9) {
            refreshControllerUI();
            return;
        }

        const channelOwners = STATE.tracks.filter(owner => getTrackMidiChannel(owner) === channel);
        const channelEvents = channelOwners.flatMap(owner => owner.pitchBendEvents || []);

        if (nextRange < oldRange) {
            const maxExistingSemitones = channelEvents.reduce((maximum, bendEvent) => {
                const raw = Math.max(0, Math.min(16383, Number(bendEvent.value ?? 8192)));
                const semitones = oldRange > 0 ? Math.abs((raw - 8192) / 8192 * oldRange) : 0;
                return Math.max(maximum, semitones);
            }, 0);
            const compressedMaxSemitones = oldRange > 0 ? maxExistingSemitones * (nextRange / oldRange) : 0;
            const formatSemitones = value => `${value.toFixed(2).replace(/\.?0+$/, '')} semitones`;
            const message = [
                `Pitch Bend Range will be reduced from ±${oldRange} to ±${nextRange} semitones.`,
                'Existing Pitch Bend values will remain unchanged, so their pitch deviation will be compressed.',
                `Maximum deviation in the current events: ±${formatSemitones(maxExistingSemitones)} → ±${formatSemitones(compressedMaxSemitones)}.`,
                '',
                'Apply this change?'
            ].join('\n');
            if (!window.confirm(message)) {
                refreshControllerUI();
                return;
            }
        } else if (nextRange > oldRange) {
            // Preserve the sounding pitch when increasing the range by scaling
            // each raw 14-bit value toward center (8192).
            const ratio = oldRange > 0 ? oldRange / nextRange : 0;
            channelOwners.forEach(owner => {
                (owner.pitchBendEvents || []).forEach(bendEvent => {
                    const raw = Math.max(0, Math.min(16383, Number(bendEvent.value ?? 8192)));
                    bendEvent.value = oldRange > 0
                        ? Math.max(0, Math.min(16383, Math.round(8192 + (raw - 8192) * ratio)))
                        : 8192;
                });
            });
        }

        channelOwners.forEach(owner => { owner.pitchBendRange = nextRange; });
        refreshActivePitchBends();
        saveHistory('Change Pitch Bend Range');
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
