import { startFadeOutAnimation } from './renderer.js';

function hslToHex(h, s, l) {
    l /= 100;
    const a = s * Math.min(l, 1 - l) / 100;
    const f = n => {
        const k = (n + h / 30) % 12;
        const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(255 * color).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

export const MIDI_MELODIC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];

export function getNextAvailableMidiChannel(excludeTrackId = null) {
    const used = new Set(STATE.tracks.filter(track => track.id !== excludeTrackId && track.linkedTo == null).map(track => Number(track.midiChannel)).filter(Number.isInteger));
    return MIDI_MELODIC_CHANNELS.find(channel => !used.has(channel)) ?? MIDI_MELODIC_CHANNELS[0];
}

export function setTrackMidiChannel(trackOrId, channel) {
    const track = typeof trackOrId === 'object' && trackOrId ? trackOrId : STATE.tracks.find(item => item.id === trackOrId);
    const value = Number(channel);
    if (!track || !Number.isInteger(value) || value < 0 || value > 15) return false;
    if (track.linkedTo != null) return false;
    const visited = new Set();
    const apply = target => {
        if (!target || visited.has(target.id)) return;
        visited.add(target.id);
        target.midiChannel = value;
        target.trackType = value === 9 ? 'drum' : 'melodic';
        STATE.tracks.filter(item => item.linkedTo === target.id).forEach(apply);
    };
    apply(track);
    return true;
}

export const TRACK_COLORS_PALETTE =[];
for (let i = 0; i < 32; i++) {
    const h = Math.floor((i * (360 / 32)) % 360);
    const s = i % 2 === 0 ? 60 : 45;
    const l = i % 2 === 0 ? 55 : 45;
    TRACK_COLORS_PALETTE.push({
        fill: hslToHex(h, s, l),
        border: hslToHex(h, s, Math.max(0, l - 15))
    });
}

const initialTracks =[];
for (let i = 0; i < 8; i++) {
    initialTracks.push({
        id: i + 1,
        name: `Track ${i + 1}`,
        color: TRACK_COLORS_PALETTE[i].fill,
        borderColor: TRACK_COLORS_PALETTE[i].border,
        notes:[],
        panEvents: [],
        pitchBendEvents: [],
        pitchBendRange: 2,
        pitchBendViewRange: 2,
        pitchBendViewCenter: 0,
        trackType: 'melodic',
        midiChannel: MIDI_MELODIC_CHANNELS[i % MIDI_MELODIC_CHANNELS.length],
        volume: 1.0,
        transpose: 0,
        waveform: 'sawtooth',
        attack: 0.0001,
        decay: 0.1,
        sustain: 0.75,
        release: 0.005,
        swing: 0,
        swingDivision: 16,
        isMuted: false,
        isSoloed: false,
        linkedTo: null
    });
}

export const STATE = {
    bpm: 120,
    ppq: 96,
    masterVolume: 1.0, 
    playbackRate: 1.0,      
    showSpectrogram: false, 
    
    zoomX: 0.5,
    zoomY: 20,
    scrollTick: 0,
    scrollPitch: 84,
    targetZoomX: 0.5,
    targetZoomY: 20,
    targetScrollTick: 0,
    targetScrollPitch: 84,
    playheadTick: 0,
    isPlaying: false,
    isRecording: false, // Runtime-only keyboard recording state; never serialized.
    isCountingIn: false, // Runtime-only pre-record count-in state; never serialized.
    recordingPreviewNotes: [], // Held recording notes; renderer-only, never serialized.
    autoScroll: false, 
    
    loopActive: false,
    loopStart: 0,
    loopEnd: 1536,

    nextNoteId: 1,
    nextAutomationEventId: 1,
    controllerMode: 'velocity',
    activeEditorSurface: 'canvas',
    controllerSelection: { active: false, startTick: 0, endTick: 0 },
    pitchBendViewTrackId: null,
    pitchBendViewRange: 2,
    targetPitchBendViewRange: 2,
    pitchBendViewCenter: 0,
    targetPitchBendViewCenter: 0,
    snap: 24,
    lastDuration: 24,
    currentTool: 'draw',
    
    tracks: initialTracks,
    activeTrackId: 1,
    
    // --- 複数選択機能関連 ---
    multiSelectMode: false,
    selectedTrackIds: new Set([1]), // 初期状態ではTrack 1を選択状態にする
    
    dyingNotes:[],
    globalTranspose: 0,

    referenceTrack: {
        isLoaded: false,
        buffer: null,
        fileName: "No File",
        isMuted: false,
        isSoloed: false,
        volume: 1.0
    },

    analyzerParams: {
        gain: 5.0,
        threshold: 0.25,
        isolate: 0.8,
        opacity: 0.8,       
        quality: "1.0",
        isAnalyzing: false,
        progress: 0
    },

    selectionBox: {
        active: false,
        startX: 0,
        startY: 0,
        currentX: 0,
        currentY: 0
    },

    get notes() {
        const track = this.tracks.find(t => t.id === this.activeTrackId);
        if (!track) return [];
        if (track.linkedTo !== null && track.linkedTo !== undefined) {
            const sourceTrack = this.tracks.find(t => t.id === track.linkedTo);
            return sourceTrack ? sourceTrack.notes : [];
        }
        return track.notes;
    },
    set notes(newNotes) {
        const track = this.tracks.find(t => t.id === this.activeTrackId);
        if (track && track.linkedTo === null) {
            track.notes = newNotes;
        }
    }
};

/** Keep the smooth Pitch Bend view synchronized with the active track's persisted display settings. */
export function syncPitchBendViewState() {
    const track = STATE.tracks.find(item => item.id === STATE.activeTrackId);
    if (!track) return null;
    const rawRange = Number(track.pitchBendViewRange ?? 2);
    const range = Math.max(0.0625, Math.min(128, Number.isFinite(rawRange) && rawRange > 0 ? rawRange : 2));
    const rawCenter = Number(track.pitchBendViewCenter ?? 0);
    const center = Math.max(-128, Math.min(128, Number.isFinite(rawCenter) ? rawCenter : 0));

    if (STATE.pitchBendViewTrackId !== track.id) {
        track.pitchBendViewRange = range;
        track.pitchBendViewCenter = center;
        STATE.pitchBendViewTrackId = track.id;
        STATE.pitchBendViewRange = STATE.targetPitchBendViewRange = range;
        STATE.pitchBendViewCenter = STATE.targetPitchBendViewCenter = center;
    } else {
        // Undo/redo replaces track objects while retaining the same active ID.
        // Detect that persisted display state has changed without interrupting
        // an in-flight zoom/pan (whose target already matches the track).
        if (Math.abs(range - STATE.targetPitchBendViewRange) > 1e-9) {
            track.pitchBendViewRange = range;
            STATE.pitchBendViewRange = STATE.targetPitchBendViewRange = range;
        }
        if (Math.abs(center - STATE.targetPitchBendViewCenter) > 1e-9) {
            track.pitchBendViewCenter = center;
            STATE.pitchBendViewCenter = STATE.targetPitchBendViewCenter = center;
        }
    }
    return track;
}

/** Return the persisted MIDI 1.0 channel assigned to a track. Linked tracks inherit their root channel. */
export function getTrackMidiChannel(trackOrId) {
    let track = typeof trackOrId === 'object' && trackOrId !== null ? trackOrId : STATE.tracks.find(t => t.id === trackOrId);
    if (!track) return MIDI_MELODIC_CHANNELS[0];
    const visited = new Set();
    while (track.linkedTo != null && !visited.has(track.id)) {
        visited.add(track.id);
        const parent = STATE.tracks.find(item => item.id === track.linkedTo);
        if (!parent) break;
        track = parent;
    }
    const channel = Number(track.midiChannel);
    if (Number.isInteger(channel) && channel >= 0 && channel <= 15) return channel;
    return track.trackType === 'drum' ? 9 : MIDI_MELODIC_CHANNELS[0];
}

export function getMelodicTrackCount() {
    return STATE.tracks.filter(track => track.trackType !== 'drum').length;
}

/** Merge channel-wide controller data. Same-tick conflicts are resolved by
 * visible track order: the later track wins, then its later event wins.
 */
export function getChannelAutomationEvents(channel, type) {
    const field = type === 'pan' ? 'panEvents' : 'pitchBendEvents';
    const byTick = new Map();
    STATE.tracks.forEach((track, trackIndex) => {
        if (getTrackMidiChannel(track) !== channel) return;
        (track[field] || []).forEach((event, eventIndex) => {
            const tick = Math.max(0, Math.round(Number(event.tick) || 0));
            byTick.set(tick, {
                ...event,
                tick,
                ...(type === 'pitchBend' ? { interpolation: event.interpolation === 'linear' ? 'linear' : 'step' } : {}),
                trackId: track.id,
                trackIndex,
                eventIndex
            });
        });
    });
    return Array.from(byTick.values()).sort((a, b) => a.tick - b.tick);
}

export function getAutomationValueAtTick(channel, type, tick) {
    const fallback = type === 'pan' ? 64 : 8192;
    let value = fallback;
    for (const event of getChannelAutomationEvents(channel, type)) {
        if (event.tick > tick) break;
        value = event.value;
    }
    return value;
}

/** Evaluate Pitch Bend at an arbitrary tick. The interpolation mode stored on
 * each destination event controls the segment leading into that event.
 * Missing modes (legacy projects and imported MIDI) default to step.
 */
export function getPitchBendValueAtTick(channel, tick) {
    const targetTick = Math.max(0, Number(tick) || 0);
    const events = getChannelAutomationEvents(channel, 'pitchBend');
    let previousTick = 0;
    let previousValue = 8192;

    for (const event of events) {
        const eventTick = Math.max(0, Number(event.tick) || 0);
        const eventValue = Math.max(0, Math.min(16383, Number(event.value) || 0));
        if (targetTick === eventTick) return eventValue;
        if (targetTick < eventTick) {
            if (event.interpolation === 'step') return previousValue;
            const span = eventTick - previousTick;
            if (span <= 0) return eventValue;
            const progress = Math.max(0, Math.min(1, (targetTick - previousTick) / span));
            return previousValue + (eventValue - previousValue) * progress;
        }
        previousTick = eventTick;
        previousValue = eventValue;
    }

    return previousValue;
}

export function getChannelPitchBendRange(channel) {
    let range = 2;
    STATE.tracks.forEach(track => {
        if (getTrackMidiChannel(track) === channel && Number.isFinite(Number(track.pitchBendRange))) {
            range = Math.max(0, Math.min(127.99, Number(track.pitchBendRange)));
        }
    });
    return range;
}

/**
 * Expand the MIDI sensitivity for a channel without changing the actual
 * semitone offset represented by its existing 14-bit events.
 * Pitch Bend Sensitivity is channel-wide, so all tracks assigned to the
 * channel are updated together (including mirrored controller data).
 */
export function ensureChannelPitchBendRange(channel, requiredSemitones) {
    const currentRange = getChannelPitchBendRange(channel);
    const requestedRange = Math.max(0, Math.min(127.99, Math.abs(Number(requiredSemitones) || 0)));
    // RPN 0,0 stores semitones plus whole cents; round upward so the requested
    // extreme remains representable instead of being clipped by MIDI export.
    const requiredRange = Math.min(127.99, Math.ceil((requestedRange - 1e-9) * 100) / 100);
    if (requiredRange <= currentRange + 1e-7) return false;

    const nextRange = requiredRange;
    const scale = currentRange > 0 ? currentRange / nextRange : 0;
    STATE.tracks.forEach(track => {
        if (getTrackMidiChannel(track) !== channel) return;
        track.pitchBendRange = nextRange;
        track.pitchBendEvents = (track.pitchBendEvents || []).map(event => ({
            ...event,
            value: Math.max(0, Math.min(16383, Math.round(8192 + (Number(event.value ?? 8192) - 8192) * scale)))
        }));
    });
    return true;
}

// --- Undo/Redo History System ---
export const History = {
    states: [],
    currentIndex: -1,
    maxSize: 512 // 履歴の最大数を倍増
};

export function initHistory() {
    History.states = [{ message: "Initial State", tracks: JSON.parse(JSON.stringify(STATE.tracks)) }];
    History.currentIndex = 0;
}

export function saveHistory(message) {
    // 現在のインデックスより先（Redo領域）を切り捨てる
    History.states = History.states.slice(0, History.currentIndex + 1);
    const snapshot = JSON.parse(JSON.stringify(STATE.tracks));
    
    // 直前の状態と完全に一致するか（不要なトグル操作を相殺）
    if (History.currentIndex >= 1) {
        const prevStateStr = JSON.stringify(History.states[History.currentIndex - 1].tracks);
        const currentStateStr = JSON.stringify(snapshot);
        if (prevStateStr === currentStateStr) {
            // Mute/Soloなどの操作で最短で元の状態に戻った場合、履歴を一つ戻して終了する
            History.currentIndex--;
            History.states.pop();
            return;
        }
    }

    History.states.push({ message, tracks: snapshot });
    
    if (History.states.length > History.maxSize) {
        History.states.shift();
    } else {
        History.currentIndex++;
    }
}

export function performUndo() {
    if (History.currentIndex > 0) {
        History.currentIndex--;
        const state = History.states[History.currentIndex];
        STATE.tracks = JSON.parse(JSON.stringify(state.tracks));
        const undoneMessage = History.states[History.currentIndex + 1].message;
        return `Undo: ${undoneMessage}`;
    }
    return null;
}

export function performRedo() {
    if (History.currentIndex < History.states.length - 1) {
        History.currentIndex++;
        const state = History.states[History.currentIndex];
        STATE.tracks = JSON.parse(JSON.stringify(state.tracks));
        return `Redo: ${state.message}`;
    }
    return null;
}
// --------------------------------

export function getMaxTick() {
    let max = 0;
    STATE.tracks.forEach(track => {
        let currentNotes = track.notes;
        if (track.linkedTo !== null) {
            const srcTrack = STATE.tracks.find(t => t.id === track.linkedTo);
            if (srcTrack) currentNotes = srcTrack.notes;
        }
        currentNotes.forEach(n => {
            const endTick = n.tick + n.duration;
            if (endTick > max) max = endTick;
        });
        (track.panEvents || []).forEach(event => { if (event.tick > max) max = event.tick; });
        (track.pitchBendEvents || []).forEach(event => { if (event.tick > max) max = event.tick; });
    });
    return Math.max(max, STATE.playheadTick);
}

export function clearSelection() {
    STATE.notes.forEach(n => n.selected = false);
}

export function getSelectedNotes() {
    return STATE.notes.filter(n => n.selected);
}

export function deleteNote(note) {
    if (!note) return;
    const track = STATE.tracks.find(t => t.id === STATE.activeTrackId);
    if (track && track.linkedTo === null) {
        STATE.dyingNotes.push({ ...note, opacity: 1.0, color: track.color });
        STATE.notes = STATE.notes.filter(n => n.id !== note.id);
        startFadeOutAnimation();
    }
}

export function deleteSelectedNotes() {
    const track = STATE.tracks.find(t => t.id === STATE.activeTrackId);
    if (!track || track.linkedTo !== null) return; 
    
    const selected = getSelectedNotes();
    if (selected.length === 0) return;
    
    selected.forEach(note => {
        STATE.dyingNotes.push({ ...note, opacity: 1.0, color: track.color });
    });
    STATE.notes = STATE.notes.filter(n => !n.selected);
    startFadeOutAnimation();
}

export function addTrack() {
    const nextId = STATE.tracks.length > 0 ? Math.max(...STATE.tracks.map(t => t.id)) + 1 : 1;
    
    const usedColors = STATE.tracks.map(t => t.color);
    let newColorObj = TRACK_COLORS_PALETTE.find(c => !usedColors.includes(c.fill));
    if (!newColorObj) newColorObj = TRACK_COLORS_PALETTE[Math.floor(Math.random() * TRACK_COLORS_PALETTE.length)];

    STATE.tracks.push({
        id: nextId,
        name: `Track ${nextId}`,
        color: newColorObj.fill,
        borderColor: newColorObj.border,
        notes:[],
        panEvents: [],
        pitchBendEvents: [],
        pitchBendRange: 2,
        pitchBendViewRange: 2,
        pitchBendViewCenter: 0,
        trackType: 'melodic',
        midiChannel: getNextAvailableMidiChannel(),
        volume: 1.0,
        transpose: 0,
        waveform: 'sawtooth',
        attack: 0.0001,
        decay: 0.1,
        sustain: 0.75,
        release: 0.005,
        swing: 0,
        swingDivision: 16,
        isMuted: false,
        isSoloed: false,
        linkedTo: null
    });
}

// 複数トラック対応版 Duplicate
export function duplicateTracks(trackIds) {
    // IDの降順で処理すると挿入インデックスがずれにくい
    [...trackIds].forEach(trackId => {
        const sourceTrack = STATE.tracks.find(t => t.id === trackId);
        if (!sourceTrack) return;
        
        const nextId = STATE.tracks.length > 0 ? Math.max(...STATE.tracks.map(t => t.id)) + 1 : 1;
        
        let copiedNotes = [];
        if (sourceTrack.linkedTo === null) {
            copiedNotes = sourceTrack.notes.map(n => ({ ...n, id: STATE.nextNoteId++, selected: false }));
        }

        const newChannel = sourceTrack.linkedTo != null ? getTrackMidiChannel(sourceTrack) : getNextAvailableMidiChannel();
        const newTrack = {
            id: nextId,
            name: `${sourceTrack.name} (Copy)`,
            color: sourceTrack.color,
            borderColor: sourceTrack.borderColor,
            notes: copiedNotes,
            panEvents: (sourceTrack.panEvents || []).map(event => ({ ...event, id: STATE.nextAutomationEventId++ })),
            pitchBendEvents: (sourceTrack.pitchBendEvents || []).map(event => ({ ...event, id: STATE.nextAutomationEventId++ })),
            pitchBendRange: sourceTrack.pitchBendRange || 2,
            pitchBendViewRange: sourceTrack.pitchBendViewRange || 2,
            pitchBendViewCenter: Number(sourceTrack.pitchBendViewCenter) || 0,
            trackType: newChannel === 9 ? 'drum' : 'melodic',
            midiChannel: newChannel,
            volume: sourceTrack.volume,
            transpose: sourceTrack.transpose,
            waveform: sourceTrack.waveform,
            attack: sourceTrack.attack,
            decay: sourceTrack.decay,
            sustain: sourceTrack.sustain,
            release: sourceTrack.release,
            swing: Math.max(0, Math.min(100, Number(sourceTrack.swing) || 0)),
            swingDivision: [4, 8, 16, 32, 64].includes(Number(sourceTrack.swingDivision)) ? Number(sourceTrack.swingDivision) : 16,
            isMuted: sourceTrack.isMuted,
            isSoloed: false,
            linkedTo: sourceTrack.linkedTo
        };

        const index = STATE.tracks.findIndex(t => t.id === trackId);
        STATE.tracks.splice(index + 1, 0, newTrack);
    });
}

export function duplicateTrack(trackId) {
    duplicateTracks([trackId]);
}

// 複数トラック対応版 Create Linked
export function createLinkedTracks(trackIds) {
    [...trackIds].forEach(trackId => {
        const sourceTrack = STATE.tracks.find(t => t.id === trackId);
        if (!sourceTrack) return;
        
        const actualSourceId = sourceTrack.linkedTo !== null ? sourceTrack.linkedTo : sourceTrack.id;
        const actualSourceTrack = STATE.tracks.find(t => t.id === actualSourceId);
        
        const nextId = STATE.tracks.length > 0 ? Math.max(...STATE.tracks.map(t => t.id)) + 1 : 1;

        const baseName = actualSourceTrack.name.replace(/\s\d+$/, '');
        let maxNum = 1;
        STATE.tracks.forEach(t => {
            if (t.name === baseName) {
                maxNum = Math.max(maxNum, 1);
            } else if (t.name.startsWith(baseName + " ")) {
                const num = parseInt(t.name.replace(baseName + " ", ""), 10);
                if (!isNaN(num)) maxNum = Math.max(maxNum, num);
            }
        });
        const newName = `${baseName} ${maxNum + 1}`;

        const newTrack = {
            id: nextId,
            name: newName,
            color: sourceTrack.color,
            borderColor: sourceTrack.borderColor,
            notes: [],
            panEvents: [],
            pitchBendEvents: [],
            pitchBendRange: sourceTrack.pitchBendRange || 2,
            pitchBendViewRange: sourceTrack.pitchBendViewRange || 2,
            pitchBendViewCenter: Number(sourceTrack.pitchBendViewCenter) || 0,
            trackType: sourceTrack.trackType || 'melodic',
            midiChannel: getTrackMidiChannel(actualSourceTrack),
            volume: sourceTrack.volume,
            transpose: sourceTrack.transpose,
            waveform: sourceTrack.waveform,
            attack: sourceTrack.attack,
            decay: sourceTrack.decay,
            sustain: sourceTrack.sustain,
            release: sourceTrack.release,
            swing: Math.max(0, Math.min(100, Number(sourceTrack.swing) || 0)),
            swingDivision: [4, 8, 16, 32, 64].includes(Number(sourceTrack.swingDivision)) ? Number(sourceTrack.swingDivision) : 16,
            isMuted: sourceTrack.isMuted,
            isSoloed: false,
            linkedTo: actualSourceId
        };

        const index = STATE.tracks.findIndex(t => t.id === trackId);
        STATE.tracks.splice(index + 1, 0, newTrack);
    });
}

export function createLinkedTrack(trackId) {
    createLinkedTracks([trackId]);
}

// 複数トラック対応版 Delete
export function deleteTracks(trackIds) {
    const idsToDelete = Array.from(trackIds);
    if (STATE.tracks.length <= idsToDelete.length) {
        alert("Cannot delete all tracks.");
        return;
    }
    
    idsToDelete.forEach(trackId => {
        STATE.tracks.forEach(t => {
            if (t.linkedTo === trackId) {
                const src = STATE.tracks.find(orig => orig.id === trackId);
                if (src) {
                    t.notes = src.notes.map(n => ({ ...n, id: STATE.nextNoteId++, selected: false }));
                }
                t.linkedTo = null;
            }
        });
    });
    
    STATE.tracks = STATE.tracks.filter(t => !idsToDelete.includes(t.id));
    
    if (idsToDelete.includes(STATE.activeTrackId)) {
        STATE.activeTrackId = STATE.tracks[0].id;
    }
    idsToDelete.forEach(id => STATE.selectedTrackIds.delete(id));
    if (STATE.selectedTrackIds.size === 0) {
        STATE.selectedTrackIds.add(STATE.activeTrackId);
    }
}

export function deleteTrack(trackId) {
    deleteTracks([trackId]);
}

// 和音分解ロジック
export function separateHarmonies(trackIds) {
    const idsToProcess = Array.from(trackIds);
    let changed = false;

    idsToProcess.forEach(trackId => {
        const sourceTrack = STATE.tracks.find(t => t.id === trackId);
        // リンクされているトラックや空のトラックは分解しない
        if (!sourceTrack || sourceTrack.linkedTo !== null || sourceTrack.notes.length === 0) return;

        // Noteを時間（Tick）順、同時なら音の高さ（Pitch）降順でソート
        const sortedNotes = JSON.parse(JSON.stringify(sourceTrack.notes))
            .sort((a, b) => a.tick - b.tick || b.pitch - a.pitch);

        const voices = [];
        
        sortedNotes.forEach(note => {
            let placed = false;
            for (let i = 0; i < voices.length; i++) {
                const voice = voices[i];
                const lastNote = voice[voice.length - 1];
                
                // モノフォニックとして鳴らせるか（前のノートが終了しているか）
                if (note.tick >= lastNote.tick + lastNote.duration) {
                    voice.push(note);
                    placed = true;
                    break;
                }
            }
            // どのボイスにも入らなければ新しいボイス（トラック）を作成
            if (!placed) {
                voices.push([note]);
            }
        });

        if (voices.length <= 1) return; 

        changed = true;

        // Voice 0 は元のトラックに上書き
        sourceTrack.notes = voices[0];
        
        const index = STATE.tracks.indexOf(sourceTrack);
        
        // Voice 1 以降は新しいトラックとして追加
        for (let i = 1; i < voices.length; i++) {
            const nextId = Math.max(...STATE.tracks.map(t => t.id)) + 1;
            const newColorObj = TRACK_COLORS_PALETTE[Math.floor(Math.random() * TRACK_COLORS_PALETTE.length)];
            const newNotes = voices[i].map(n => ({ ...n, id: STATE.nextNoteId++, selected: false }));

            const newTrack = {
                id: nextId,
                name: `${sourceTrack.name} (Voice ${i + 1})`,
                color: newColorObj.fill,
                borderColor: newColorObj.border,
                notes: newNotes,
                panEvents: (sourceTrack.panEvents || []).map(event => ({ ...event, id: STATE.nextAutomationEventId++ })),
                pitchBendEvents: (sourceTrack.pitchBendEvents || []).map(event => ({ ...event, id: STATE.nextAutomationEventId++ })),
                pitchBendRange: sourceTrack.pitchBendRange || 2,
                pitchBendViewRange: sourceTrack.pitchBendViewRange || 2,
                pitchBendViewCenter: Number(sourceTrack.pitchBendViewCenter) || 0,
                trackType: 'melodic',
                midiChannel: getNextAvailableMidiChannel(),
                volume: sourceTrack.volume,
                transpose: sourceTrack.transpose,
                waveform: sourceTrack.waveform,
                attack: sourceTrack.attack,
                decay: sourceTrack.decay,
                sustain: sourceTrack.sustain,
                release: sourceTrack.release,
                swing: Math.max(0, Math.min(100, Number(sourceTrack.swing) || 0)),
                swingDivision: [4, 8, 16, 32, 64].includes(Number(sourceTrack.swingDivision)) ? Number(sourceTrack.swingDivision) : 16,
                isMuted: sourceTrack.isMuted,
                isSoloed: false,
                linkedTo: null
            };
            
            STATE.tracks.splice(index + i, 0, newTrack);
            // 分解されたトラックも選択状態にしておく
            STATE.selectedTrackIds.add(nextId);
        }
        
        if (!sourceTrack.name.includes("Voice")) {
             sourceTrack.name = `${sourceTrack.name} (Voice 1)`;
        }
    });
    return changed;
}

// トラック結合ロジック
export function mergeTracks(trackIds) {
    if (trackIds.size < 2) return false;
    
    // パネル上の表示順（STATE.tracksの配列順）で並べ替え
    const tracksToMerge = STATE.tracks.filter(t => trackIds.has(t.id));
    if (tracksToMerge.length < 2) return false;
    
    // 一番上のトラックをベースにする
    const baseTrack = tracksToMerge[0];
    
    // ベーストラックがリンクトラックなら実体化する
    if (baseTrack.linkedTo !== null) {
        const src = STATE.tracks.find(t => t.id === baseTrack.linkedTo);
        if (src) {
            baseTrack.notes = JSON.parse(JSON.stringify(src.notes)).map(n => ({
                ...n, 
                id: STATE.nextNoteId++, 
                pitch: Math.max(0, Math.min(127, n.pitch + (baseTrack.transpose || 0)))
            }));
        }
        baseTrack.linkedTo = null;
        baseTrack.transpose = 0; 
    }
    
    for (let i = 1; i < tracksToMerge.length; i++) {
        const t = tracksToMerge[i];
        let notesToAdd = t.notes;
        
        if (t.linkedTo !== null) {
            const src = STATE.tracks.find(x => x.id === t.linkedTo);
            if (src) {
                notesToAdd = src.notes;
            }
        }
        
        // ベーストラックとのトランスポーズの差分をピッチに適用して結合
        const pitchOffset = (t.transpose || 0) - (baseTrack.transpose || 0);
        // Channel-wide automation is merged with later source tracks taking precedence at equal ticks.
        (t.panEvents || []).forEach(event => {
            baseTrack.panEvents.push({ ...event, id: STATE.nextAutomationEventId++ });
        });
        (t.pitchBendEvents || []).forEach(event => {
            baseTrack.pitchBendEvents.push({ ...event, id: STATE.nextAutomationEventId++ });
        });
        baseTrack.panEvents.sort((a, b) => a.tick - b.tick);
        baseTrack.pitchBendEvents.sort((a, b) => a.tick - b.tick);
        if (t.pitchBendRange !== undefined) baseTrack.pitchBendRange = t.pitchBendRange;

        notesToAdd.forEach(n => {
            baseTrack.notes.push({
                ...n,
                id: STATE.nextNoteId++,
                pitch: Math.max(0, Math.min(127, n.pitch + pitchOffset)),
                selected: false
            });
        });
        
        // 結合元のトラックを削除
        deleteTrack(t.id);
    }
    
    STATE.selectedTrackIds.clear();
    STATE.selectedTrackIds.add(baseTrack.id);
    STATE.activeTrackId = baseTrack.id;
    return true;
}

export function loadParsedMIDI(parsedData, appendMode, overrideBpm, treatChannel10AsDrum = true) {
    if (overrideBpm && parsedData.bpm) {
        STATE.bpm = parsedData.bpm;
        const bpmInput = document.getElementById('bpm-input');
        if (bpmInput) bpmInput.value = STATE.bpm;
    }
    if (!appendMode) {
        STATE.tracks = [];
        STATE.selectedTrackIds.clear();
        STATE.pitchBendViewTrackId = null;
    }
    const nextId = () => STATE.tracks.length ? Math.max(...STATE.tracks.map(track => track.id)) + 1 : 1;
    const usedColors = () => STATE.tracks.map(track => track.color);
    const remapChannel10 = new Map();
    parsedData.tracks.forEach((parsedTrack, index) => {
        const id = nextId();
        let channel = Number.isInteger(parsedTrack._sourceMidiChannel) ? parsedTrack._sourceMidiChannel : MIDI_MELODIC_CHANNELS[Math.min(index, MIDI_MELODIC_CHANNELS.length - 1)];
        if (channel < 0 || channel > 15) channel = MIDI_MELODIC_CHANNELS[0];
        if (channel === 9 && !treatChannel10AsDrum) {
            if (!remapChannel10.has(9)) {
                const used = new Set([...STATE.tracks.map(track => getTrackMidiChannel(track)), ...parsedData.tracks.map(item => item._sourceMidiChannel).filter(item => Number.isInteger(item) && item !== 9)]);
                remapChannel10.set(9, MIDI_MELODIC_CHANNELS.find(item => !used.has(item)) ?? MIDI_MELODIC_CHANNELS[0]);
            }
            channel = remapChannel10.get(9);
        }
        let color = TRACK_COLORS_PALETTE.find(item => !usedColors().includes(item.fill));
        if (!color) color = TRACK_COLORS_PALETTE[Math.floor(Math.random() * TRACK_COLORS_PALETTE.length)];
        const notes = (parsedTrack.notes || []).map(note => ({ velocity: 100, ...note, id: STATE.nextNoteId++, selected: false }));
        STATE.tracks.push({
            id, name: parsedTrack.name || `MIDI Track ${id}`, color: color.fill, borderColor: color.border,
            notes, panEvents: (parsedTrack._panEvents || []).map(event => ({ ...event, id: STATE.nextAutomationEventId++ })),
            pitchBendEvents: (parsedTrack._pitchBendEvents || []).map(event => ({ ...event, id: STATE.nextAutomationEventId++ })),
            pitchBendRange: parsedTrack._pitchBendRange ?? 2, pitchBendViewRange: 2, pitchBendViewCenter: 0,
            trackType: channel === 9 ? 'drum' : 'melodic', midiChannel: channel,
            sourceMidiChannel: parsedTrack._sourceMidiChannel ?? null,
            volume: 1.0, transpose: 0, waveform: 'sawtooth', attack: 0.0001, decay: 0.1, sustain: 0.75, release: 0.005,
            swing: 0, swingDivision: 16, isMuted: false, isSoloed: false, linkedTo: null
        });
    });
    if (STATE.tracks.length > 0 && (!STATE.activeTrackId || !STATE.tracks.find(track => track.id === STATE.activeTrackId))) {
        STATE.activeTrackId = STATE.tracks[0].id;
        STATE.selectedTrackIds.clear();
        STATE.selectedTrackIds.add(STATE.activeTrackId);
    }
}
