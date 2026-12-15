import { STATE, getTrackMidiChannel, getChannelAutomationEvents, getChannelPitchBendRange, syncPitchBendViewState } from './state.js';
import { tickToX } from './utils.js';

let canvas = null;
let ctx = null;
let rangeCanvas = null;
let rangeCtx = null;
let rulerCanvas = null;
let rulerCtx = null;
let highlightedEvent = null;

const ORANGE = '#d29a66';
const GREEN = '#32b84d';

export function setControllerHoverTarget(target) {
    const next = target ? { id: target.id, trackId: target.trackId } : null;
    const unchanged = highlightedEvent?.id === next?.id && highlightedEvent?.trackId === next?.trackId;
    if (unchanged) return false;
    highlightedEvent = next;
    return true;
}

export function initControllerRenderer(controllerCanvas, selectionCanvas = null, valueRulerCanvas = null) {
    canvas = controllerCanvas;
    ctx = canvas?.getContext('2d') || null;
    rangeCanvas = selectionCanvas;
    rangeCtx = rangeCanvas?.getContext('2d') || null;
    rulerCanvas = valueRulerCanvas;
    rulerCtx = rulerCanvas?.getContext('2d') || null;
}

function getVisibleTickEnd(width) {
    return STATE.scrollTick + width / Math.max(0.01, STATE.zoomX);
}

function drawTickGrid(width, height) {
    if (!ctx) return;
    const bar = STATE.ppq * 4;
    const subdivision = STATE.ppq / 4;
    let tick = Math.floor(STATE.scrollTick / subdivision) * subdivision;
    const endTick = getVisibleTickEnd(width);

    while (tick <= endTick) {
        const x = tickToX(tick);
        if (x >= 0 && x <= width) {
            const isBar = tick % bar === 0;
            const isBeat = tick % STATE.ppq === 0;
            ctx.strokeStyle = isBar ? '#50595c' : isBeat ? '#343b3e' : '#292f31';
            ctx.lineWidth = isBar ? 1.6 : 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(x) + 0.5, 0);
            ctx.lineTo(Math.round(x) + 0.5, height);
            ctx.stroke();
        }
        tick += subdivision;
    }
}

function valueToY(value, max, height) {
    const pad = 8;
    return height - pad - (Math.max(0, Math.min(max, value)) / max) * (height - pad * 2);
}

function panValueToY(value, height) {
    const pad = 8;
    const signedPan = Number(value) - 64;
    return height / 2 - (signedPan / 64) * (height / 2 - pad);
}

function getPitchBendViewRange() {
    syncPitchBendViewState();
    return Math.max(0.0625, Math.min(128, Number(STATE.pitchBendViewRange) || 2));
}

function getPitchBendViewCenter() {
    syncPitchBendViewState();
    return Math.max(-128, Math.min(128, Number(STATE.pitchBendViewCenter) || 0));
}

function pitchBendRawToSemitones(value) {
    const channel = getTrackMidiChannel(STATE.activeTrackId);
    const sensitivity = getChannelPitchBendRange(channel);
    if (!(sensitivity > 0)) return 0;
    return ((Math.max(0, Math.min(16383, Number(value ?? 8192))) - 8192) / 8192) * sensitivity;
}

function pitchBendSemitonesToY(semitones, height) {
    const pad = 8;
    const viewRange = getPitchBendViewRange();
    return height / 2 - ((Number(semitones) - getPitchBendViewCenter()) / viewRange) * (height / 2 - pad);
}

function getValueGridTicks(mode, height) {
    if (mode === 'pitchBend') {
        const range = getPitchBendViewRange();
        const center = getPitchBendViewCenter();
        const pxPerSemitone = (height - 16) / (2 * range);
        const requiredStep = 24 / Math.max(0.1, pxPerSemitone);
        const niceSteps = [0.5, 1, 2, 4, 8, 16, 32, 64, 128];
        const step = niceSteps.find(candidate => candidate >= requiredStep) || 128;
        const minValue = center - range;
        const maxValue = center + range;
        const values = new Map();
        const first = Math.ceil((minValue - 1e-8) / step) * step;
        for (let value = first; value <= maxValue + 1e-6; value += step) {
            const rounded = Math.round(value * 100) / 100;
            const label = Math.abs(rounded) < 1e-8 ? '0' : `${rounded > 0 ? '+' : '−'}${Math.abs(rounded)}`;
            values.set(rounded, label);
        }
        if (minValue <= 0 && maxValue >= 0) values.set(0, '0');
        return [...values.entries()]
            .map(([semitones, label]) => ({ semitones, label, major: true, center: Math.abs(semitones) < 1e-8 }))
            .sort((a, b) => a.semitones - b.semitones);
    }

    const values = [];
    for (let value = 0; value <= 112; value += 16) {
        const major = value % 32 === 0;
        let label = '';
        if (mode === 'pan') {
            if (value === 0) label = 'L';
            else if (value === 64) label = 'C';
        } else if (major) {
            label = String(value);
        }
        values.push({ value, label, major, center: mode === 'pan' && value === 64 });
    }
    values.push({ value: 127, label: mode === 'pan' ? 'R' : '127', major: true, center: false });
    return values;
}

function getYForValue(tick, mode, height) {
    if (mode === 'pitchBend') return pitchBendSemitonesToY(tick.semitones, height);
    return mode === 'pan' ? panValueToY(tick.value, height) : valueToY(tick.value, 127, height);
}

function drawValueGrid(width, height, mode) {
    const ticks = getValueGridTicks(mode, height);
    ticks.forEach(tick => {
        const y = getYForValue(tick, mode, height);
        ctx.strokeStyle = tick.center ? '#777f82' : tick.major ? '#343b3e' : '#292f31';
        ctx.lineWidth = tick.center ? 1.35 : 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(width, Math.round(y) + 0.5);
        ctx.stroke();
    });
}

function renderValueRuler(height, mode) {
    if (!rulerCanvas || !rulerCtx) return;
    const width = rulerCanvas.width;
    rulerCtx.clearRect(0, 0, width, height);
    rulerCtx.fillStyle = '#252a2c';
    rulerCtx.fillRect(0, 0, width, height);

    const ticks = getValueGridTicks(mode, height);
    rulerCtx.font = '10px sans-serif';
    rulerCtx.textAlign = 'right';
    rulerCtx.textBaseline = 'middle';

    ticks.forEach(tick => {
        const y = getYForValue(tick, mode, height);
        rulerCtx.strokeStyle = tick.center ? '#929a9d' : tick.major ? '#50595c' : '#343b3e';
        rulerCtx.lineWidth = tick.center ? 1.4 : 1;
        rulerCtx.beginPath();
        rulerCtx.moveTo(width - (tick.major ? 7 : 4), Math.round(y) + 0.5);
        rulerCtx.lineTo(width, Math.round(y) + 0.5);
        rulerCtx.stroke();

        if (tick.label) {
            rulerCtx.fillStyle = tick.center ? '#f0f2f2' : '#b6bec1';
            const labelY = Math.max(6, Math.min(height - 6, y));
            rulerCtx.fillText(tick.label, width - 10, labelY);
        }
    });

    rulerCtx.strokeStyle = '#111516';
    rulerCtx.lineWidth = 1;
    rulerCtx.beginPath();
    rulerCtx.moveTo(width - 0.5, 0);
    rulerCtx.lineTo(width - 0.5, height);
    rulerCtx.stroke();
}

function renderVelocity(width, height) {
    const activeTrack = STATE.tracks.find(t => t.id === STATE.activeTrackId);
    if (!activeTrack) return;
    const notes = STATE.notes;
    const bottom = height - 8;
    notes.forEach(note => {
        const x = tickToX(note.tick);
        const endX = tickToX(note.tick + note.duration);
        const velocity = Math.max(1, Math.min(127, Number(note.velocity ?? 100)));
        const y = valueToY(velocity, 127, height);
        if (endX < 0 || x > width) return;
        ctx.strokeStyle = note.selected ? '#ffffff' : activeTrack.color;
        ctx.lineWidth = note.selected ? 2 : 1.2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(endX, y);
        ctx.stroke();
        ctx.fillStyle = note.selected ? '#ffffff' : activeTrack.color;
        ctx.fillRect(x - 2, y, 4, Math.max(1, bottom - y));
        ctx.fillRect(x - 3, y - 2, 6, 4);
    });
}

function renderAutomation(width, height, type) {
    const channel = getTrackMidiChannel(STATE.activeTrackId);
    const isPan = type === 'pan';
    const events = getChannelAutomationEvents(channel, type);
    if (!events.length) return;
    ctx.strokeStyle = isPan ? '#78a9cc' : ORANGE;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let previousX = 0;
    let previousY = isPan ? height / 2 : pitchBendSemitonesToY(0, height);
    ctx.moveTo(previousX, previousY);
    events.forEach(event => {
        const x = tickToX(event.tick);
        const y = isPan ? panValueToY(event.value, height) : pitchBendSemitonesToY(pitchBendRawToSemitones(event.value), height);
        if (isPan || event.interpolation === 'step') {
            ctx.lineTo(x, previousY);
            ctx.lineTo(x, y);
        } else {
            ctx.lineTo(x, y);
        }
        previousX = x;
        previousY = y;
    });
    ctx.lineTo(width, previousY);
    ctx.stroke();

    events.forEach(event => {
        const x = tickToX(event.tick);
        const y = isPan ? panValueToY(event.value, height) : pitchBendSemitonesToY(pitchBendRawToSemitones(event.value), height);
        if (x < -10 || x > width + 10) return;
        const isHighlighted = highlightedEvent?.id === event.id && highlightedEvent?.trackId === event.trackId;
        ctx.save();
        const pointColor = isPan ? '#78a9cc' : ORANGE;
        if (isHighlighted) {
            ctx.beginPath();
            ctx.fillStyle = isPan ? 'rgba(120,169,204,0.38)' : 'rgba(210,154,102,0.38)';
            ctx.arc(x, y, 9, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.fillStyle = pointColor;
        ctx.beginPath();
        ctx.arc(x, y, 3.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#171a1b';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
    });
}

function drawControllerSelection(ctxTarget, width, height, isCompact = false) {
    const selection = STATE.controllerSelection;
    if (!selection?.active) return;
    const x1 = tickToX(selection.startTick);
    const x2 = tickToX(selection.endTick);
    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    if (right < 0 || left > width) return;

    ctxTarget.fillStyle = isCompact ? 'rgba(205,212,215,0.22)' : 'rgba(205,212,215,0.10)';
    ctxTarget.fillRect(left, isCompact ? 1 : 0, Math.max(0, right - left), isCompact ? height - 2 : height);
    ctxTarget.strokeStyle = isCompact ? 'rgba(210,218,221,0.82)' : 'rgba(190,200,204,0.62)';
    ctxTarget.lineWidth = 1;
    ctxTarget.setLineDash(isCompact ? [] : [3, 3]);
    ctxTarget.strokeRect(left + 0.5, isCompact ? 1.5 : 0.5, Math.max(0, right - left - 1), isCompact ? height - 3 : height - 1);
    ctxTarget.setLineDash([]);

    // Neutral edge accents keep the selected interval distinct without introducing hue.
    ctxTarget.fillStyle = 'rgba(225,232,235,0.82)';
    ctxTarget.fillRect(left - 1, isCompact ? 1 : 0, 2, isCompact ? height - 2 : height);
    ctxTarget.fillRect(right - 1, isCompact ? 1 : 0, 2, isCompact ? height - 2 : height);
}

export function renderControllerLane() {
    if (!canvas || !ctx) return;
    const width = canvas.width;
    const height = canvas.height;
    const mode = STATE.controllerMode;
    if (mode === 'pitchBend') syncPitchBendViewState();
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#202426';
    ctx.fillRect(0, 0, width, height);
    drawTickGrid(width, height);
    drawValueGrid(width, height, mode);
    renderValueRuler(height, mode);

    drawControllerSelection(ctx, width, height, false);

    if (mode === 'velocity') renderVelocity(width, height);
    else renderAutomation(width, height, mode === 'pan' ? 'pan' : 'pitchBend');

    const playheadX = tickToX(STATE.playheadTick);
    if (playheadX >= -5 && playheadX <= width + 5) {
        ctx.strokeStyle = 'rgba(50,184,77,0.18)';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(playheadX, 0);
        ctx.lineTo(playheadX, height);
        ctx.stroke();
        ctx.strokeStyle = GREEN;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(playheadX, 0);
        ctx.lineTo(playheadX, height);
        ctx.stroke();
    }

    ctx.strokeStyle = '#111516';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
    renderControllerRangeBar();
}

export function renderControllerRangeBar() {
    if (!rangeCanvas || !rangeCtx) return;
    const width = rangeCanvas.width;
    const height = rangeCanvas.height;
    rangeCtx.clearRect(0, 0, width, height);
    rangeCtx.fillStyle = '#3b4043';
    rangeCtx.fillRect(0, 0, width, height);

    const bar = STATE.ppq * 4;
    const subdivision = STATE.ppq / 4;
    let tick = Math.floor(STATE.scrollTick / subdivision) * subdivision;
    const endTick = getVisibleTickEnd(width);
    rangeCtx.font = '11px sans-serif';
    rangeCtx.textBaseline = 'alphabetic';

    while (tick <= endTick) {
        const x = tickToX(tick);
        if (x >= 0 && x <= width) {
            const isBar = tick % bar === 0;
            const isBeat = tick % STATE.ppq === 0;
            rangeCtx.strokeStyle = isBar ? '#747d80' : isBeat ? '#51595c' : '#41494c';
            rangeCtx.lineWidth = isBar ? 1.4 : 1;
            rangeCtx.beginPath();
            rangeCtx.moveTo(Math.round(x) + 0.5, isBar ? 0 : 9);
            rangeCtx.lineTo(Math.round(x) + 0.5, height);
            rangeCtx.stroke();
            if (isBar) {
                rangeCtx.fillStyle = '#d0d5d6';
                rangeCtx.fillText(String(Math.round(tick / bar) + 1), x + 5, Math.min(19, height - 5));
            }
        }
        tick += subdivision;
    }

    drawControllerSelection(rangeCtx, width, height, true);

    // A line-only playhead: no triangular marker.
    const playheadX = tickToX(STATE.playheadTick);
    if (playheadX >= -3 && playheadX <= width + 3) {
        rangeCtx.strokeStyle = 'rgba(50,184,77,0.22)';
        rangeCtx.lineWidth = 4;
        rangeCtx.beginPath();
        rangeCtx.moveTo(playheadX, 0);
        rangeCtx.lineTo(playheadX, height);
        rangeCtx.stroke();
        rangeCtx.strokeStyle = GREEN;
        rangeCtx.lineWidth = 1.5;
        rangeCtx.beginPath();
        rangeCtx.moveTo(playheadX, 0);
        rangeCtx.lineTo(playheadX, height);
        rangeCtx.stroke();
    }

    rangeCtx.strokeStyle = '#111516';
    rangeCtx.lineWidth = 1;
    rangeCtx.strokeRect(0.5, 0.5, width - 1, height - 1);
}
