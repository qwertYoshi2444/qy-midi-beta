import { STATE, saveHistory } from './state.js';
import { renderAll } from './renderer.js';

const GRID_DENOMINATORS = ['1/64', '1/32', '1/16', '1/8', '1/4'];
let targetTrackId = null;
let onApplied = () => {};

export function getQuantizeGridTicks(resolution, ppq = STATE.ppq) {
    const denominator = Number(String(resolution).split('/')[1]);
    const ticksPerQuarter = Number(ppq);
    if (!GRID_DENOMINATORS.includes(resolution) || !Number.isFinite(denominator) || denominator <= 0 || !Number.isFinite(ticksPerQuarter) || ticksPerQuarter <= 0) {
        throw new Error('Unsupported quantize resolution.');
    }
    return Math.max(1, Math.round(ticksPerQuarter * (4 / denominator)));
}

export function quantizeTrackNotes(track, resolution, ppq = STATE.ppq) {
    if (!track || track.linkedTo != null || !Array.isArray(track.notes)) return false;
    const gridTicks = getQuantizeGridTicks(resolution, ppq);
    let changed = false;
    track.notes.forEach(note => {
        const oldTick = Number(note.tick) || 0;
        const newTick = Math.max(0, Math.round(oldTick / gridTicks) * gridTicks);
        if (newTick !== oldTick) {
            note.tick = newTick;
            changed = true;
        }
    });
    if (changed) track.notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
    return changed;
}

function showConfirmation(show) {
    const main = document.getElementById('quantize-main');
    const confirmation = document.getElementById('quantize-confirmation');
    if (main) main.hidden = show;
    if (confirmation) confirmation.hidden = !show;
}

export function openQuantizeModal(trackId, appliedCallback = () => {}) {
    if (STATE.isRecording || STATE.isPlaying) return false;
    const track = STATE.tracks.find(item => item.id === trackId);
    if (!track) return false;
    if (track.linkedTo != null) return false;

    targetTrackId = trackId;
    onApplied = appliedCallback;

    const modal = document.getElementById('quantize-modal');
    const trackName = document.getElementById('quantize-track-name');
    const select = document.getElementById('quantize-resolution');
    if (!modal || !select) return false;

    if (trackName) trackName.textContent = track.name;
    select.value = '1/16';
    showConfirmation(false);
    modal.classList.add('show');
    return true;
}

function applyQuantize() {
    const track = STATE.tracks.find(item => item.id === targetTrackId);
    const select = document.getElementById('quantize-resolution');
    if (!track || track.linkedTo != null || !select) return false;

    const changed = quantizeTrackNotes(track, select.value, STATE.ppq);

    if (changed) {
        saveHistory('Quantize Notes');
        renderAll();
        onApplied(track);
    }

    document.getElementById('quantize-modal')?.classList.remove('show');
    targetTrackId = null;
    return changed;
}

export function initQuantize(options = {}) {
    onApplied = options.onApplied || (() => {});
    const modal = document.getElementById('quantize-modal');
    if (!modal) return;

    const closeQuantize = () => {
        modal.classList.remove('show');
        targetTrackId = null;
        showConfirmation(false);
    };
    window.addEventListener('qym:project-will-change', closeQuantize);
    window.addEventListener('qym:project-loaded', closeQuantize);
    window.addEventListener('qym:new-project', closeQuantize);

    document.getElementById('quantize-cancel')?.addEventListener('click', closeQuantize);
    document.getElementById('quantize-apply')?.addEventListener('click', () => showConfirmation(true));
    document.getElementById('quantize-back')?.addEventListener('click', () => showConfirmation(false));
    document.getElementById('quantize-confirm')?.addEventListener('click', applyQuantize);

    modal.addEventListener('click', event => {
        if (event.target === modal) closeQuantize();
    });
}
