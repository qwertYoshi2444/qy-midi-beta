import {
    STATE, clearSelection, deleteSelectedNotes, saveHistory,
    getTrackMidiChannel, getChannelAutomationEvents
} from './state.js';
import { refreshActivePitchBends } from './audio-engine.js';

let noteClipboardData = [];
let controllerClipboardData = null;

function copyNotePayload(notes) {
    if (!notes.length) return null;
    const ordered = [...notes].sort((a, b) => a.tick - b.tick);
    const baseTick = ordered[0].tick;
    return ordered.map(note => ({
        pitch: note.pitch,
        relativeTick: note.tick - baseTick,
        duration: note.duration,
        velocity: Number.isFinite(note.velocity) ? note.velocity : 100,
        muted: note.muted || false
    }));
}

function pasteBaseTick() {
    let tick = Math.max(0, Number(STATE.playheadTick) || 0);
    if (STATE.snap > 0) tick = Math.floor(tick / STATE.snap) * STATE.snap;
    return tick;
}

function copyCanvasNotes() {
    const selected = STATE.notes.filter(note => note.selected);
    const payload = copyNotePayload(selected);
    if (!payload) return false;
    noteClipboardData = payload;
    return true;
}

function getControllerRange() {
    const selection = STATE.controllerSelection;
    if (!selection?.active) return null;
    const startTick = Math.max(0, Math.min(selection.startTick, selection.endTick));
    const endTick = Math.max(selection.startTick, selection.endTick);
    return endTick > startTick ? { startTick, endTick } : null;
}

function copyControllerRange() {
    const range = getControllerRange();
    if (!range) return false;

    const track = STATE.tracks.find(item => item.id === STATE.activeTrackId);
    if (!track) return false;
    const mode = STATE.controllerMode;

    if (mode === 'velocity') {
        const notes = STATE.notes
            .filter(note => note.tick >= range.startTick && note.tick < range.endTick)
            .sort((a, b) => a.tick - b.tick);
        if (!notes.length) return false;
        const payload = notes.map(note => ({
            pitch: note.pitch,
            relativeTick: note.tick - range.startTick,
            duration: note.duration,
            velocity: Number.isFinite(note.velocity) ? note.velocity : 100,
            muted: note.muted || false
        }));
        controllerClipboardData = { mode, items: payload };
        return true;
    }

    const channel = getTrackMidiChannel(track);
    const type = mode === 'pan' ? 'pan' : 'pitchBend';
    const events = getChannelAutomationEvents(channel, type)
        .filter(event => event.tick >= range.startTick && event.tick < range.endTick)
        .map(event => ({
            relativeTick: event.tick - range.startTick,
            value: Number(event.value),
            ...(type === 'pitchBend' ? { interpolation: event.interpolation === 'linear' ? 'linear' : 'step' } : {})
        }));
    if (!events.length) return false;
    controllerClipboardData = { mode, type, items: events };
    return true;
}

export function copyNotes() {
    return STATE.activeEditorSurface === 'controller' ? copyControllerRange() : copyCanvasNotes();
}

function cutCanvasNotes() {
    const selected = STATE.notes.filter(note => note.selected);
    if (!selected.length) return false;
    copyCanvasNotes();
    deleteSelectedNotes();
    saveHistory('Cut Notes');
    return true;
}

function cutControllerRange() {
    const range = getControllerRange();
    if (!range) return false;
    const track = STATE.tracks.find(item => item.id === STATE.activeTrackId);
    if (!track || track.linkedTo !== null) return false;

    if (!copyControllerRange()) return false;

    if (STATE.controllerMode === 'velocity') {
        track.notes = (track.notes || []).filter(note => note.tick < range.startTick || note.tick >= range.endTick);
        saveHistory('Cut Controller Range');
        return true;
    }

    const channel = getTrackMidiChannel(track);
    const field = STATE.controllerMode === 'pan' ? 'panEvents' : 'pitchBendEvents';
    STATE.tracks.forEach(owner => {
        if (getTrackMidiChannel(owner) === channel) {
            owner[field] = (owner[field] || []).filter(event => event.tick < range.startTick || event.tick >= range.endTick);
        }
    });
    if (field === 'pitchBendEvents') refreshActivePitchBends();
    saveHistory('Cut Controller Range');
    return true;
}

export function cutNotes() {
    return STATE.activeEditorSurface === 'controller' ? cutControllerRange() : cutCanvasNotes();
}

function pasteCanvasNotes(payload = noteClipboardData) {
    if (!payload.length) return false;
    const baseTick = pasteBaseTick();
    clearSelection();
    payload.forEach(item => {
        STATE.notes.push({
            id: STATE.nextNoteId++,
            pitch: item.pitch,
            tick: baseTick + item.relativeTick,
            duration: item.duration,
            velocity: Number.isFinite(item.velocity) ? item.velocity : 100,
            selected: true,
            muted: item.muted || false
        });
    });
    saveHistory('Paste Notes');
    return true;
}

function pasteControllerRange() {
    if (!controllerClipboardData?.items?.length || controllerClipboardData.mode !== STATE.controllerMode) return false;
    const track = STATE.tracks.find(item => item.id === STATE.activeTrackId);
    if (!track || track.linkedTo !== null) return false;
    const baseTick = pasteBaseTick();

    if (controllerClipboardData.mode === 'velocity') {
        clearSelection();
        controllerClipboardData.items.forEach(item => {
            STATE.notes.push({
                id: STATE.nextNoteId++,
                pitch: item.pitch,
                tick: baseTick + item.relativeTick,
                duration: item.duration,
                velocity: Number.isFinite(item.velocity) ? item.velocity : 100,
                selected: true,
                muted: item.muted || false
            });
        });
        saveHistory('Paste Controller Range');
        return true;
    }

    const type = controllerClipboardData.type;
    const field = type === 'pan' ? 'panEvents' : 'pitchBendEvents';
    const channel = getTrackMidiChannel(track);
    const newEvents = controllerClipboardData.items.map(item => ({
        id: STATE.nextAutomationEventId++,
        tick: baseTick + item.relativeTick,
        value: item.value,
        ...(type === 'pitchBend' ? { interpolation: item.interpolation === 'linear' ? 'linear' : 'step' } : {})
    }));
    const destinationTicks = new Set(newEvents.map(event => event.tick));

    STATE.tracks.forEach(owner => {
        if (getTrackMidiChannel(owner) === channel) {
            owner[field] = (owner[field] || []).filter(event => !destinationTicks.has(event.tick));
        }
    });
    if (!track[field]) track[field] = [];
    track[field].push(...newEvents);
    track[field].sort((a, b) => a.tick - b.tick);

    if (type === 'pitchBend') refreshActivePitchBends();
    saveHistory('Paste Controller Range');
    return true;
}

export function pasteNotes() {
    return STATE.activeEditorSurface === 'controller' ? pasteControllerRange() : pasteCanvasNotes();
}
