import { STATE, TRACK_COLORS_PALETTE, saveHistory, MIDI_MELODIC_CHANNELS } from './state.js';
import { renderAll } from './renderer.js';
import { startKeyboardVoice, stopKeyboardVoice } from './audio-engine.js';
import { CHORD_TEMPLATES, detectChord } from './chord-theory.js';
import { analyzeChordProgression, inferHarmonyKey, generateHarmonies } from './harmony-engine.js';
import { ARPEGGIO_PATTERNS, VOICING_PRESETS } from './music-tool-presets.js';
import { initPresetPickers } from './preset-picker.js';

export { ARPEGGIO_PATTERNS };

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const STEP_TICKS = {
    quarter: 96,
    eighth: 48,
    sixteenth: 24,
    thirtysecond: 12,
    'eighth-triplet': 32,
    'sixteenth-triplet': 16,
    'dotted-eighth': 72
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;
const unique = values => [...new Set(values)];
const noteEnd = note => Number(note.tick || 0) + Math.max(1, Number(note.duration || 1));

function effectiveTrackNotes(track) {
    if (!track) return [];
    let source = track;
    const visited = new Set();
    while (source?.linkedTo !== null && source?.linkedTo !== undefined && !visited.has(source.id)) {
        visited.add(source.id);
        const next = STATE.tracks.find(item => item.id === source.linkedTo);
        if (!next) break;
        source = next;
    }
    const transpose = Number(track.transpose || 0);
    return (source?.notes || []).map(note => ({
        ...note,
        pitch: clamp(Math.round(Number(note.pitch || 0) + transpose), 0, 127),
        tick: Math.max(0, Math.round(Number(note.tick || 0))),
        duration: Math.max(1, Math.round(Number(note.duration || 1))),
        velocity: clamp(Math.round(Number(note.velocity ?? 100)), 1, 127)
    }));
}

export function getGeneratorInputNotes(trackId, selectedOnly = true) {
    const track = STATE.tracks.find(item => item.id === Number(trackId));
    if (!track) return [];
    const notes = effectiveTrackNotes(track).filter(note => !note.muted);
    const selected = selectedOnly ? notes.filter(note => note.selected) : [];
    return (selected.length ? selected : notes).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

export function groupChordNotes(notes, tolerance = null) {
    const sorted = (notes || []).filter(note => Number.isFinite(Number(note.pitch))).slice()
        .sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
    if (!sorted.length) return [];
    const onsetTolerance = tolerance ?? Math.max(1, Math.round((STATE.ppq || 96) / 16));
    const groups = [];
    let current = null;
    sorted.forEach(note => {
        const tick = Math.max(0, Number(note.tick) || 0);
        if (!current || tick - current.anchorTick > onsetTolerance) {
            current = { anchorTick: tick, notes: [] };
            groups.push(current);
        }
        current.notes.push(note);
    });
    return groups.map(group => {
        const pitches = unique(group.notes.map(note => clamp(Math.round(note.pitch), 0, 127))).sort((a, b) => a - b);
        const start = Math.min(...group.notes.map(note => Number(note.tick) || 0));
        const end = Math.max(...group.notes.map(noteEnd));
        return {
            start: Math.max(0, Math.round(start)),
            end: Math.max(Math.round(start) + 1, Math.round(end)),
            duration: Math.max(1, Math.round(end - start)),
            notes: group.notes,
            pitches,
            pitchClasses: unique(pitches.map(pitch => mod(pitch, 12))).sort((a, b) => a - b),
            velocity: Math.round(group.notes.reduce((sum, note) => sum + (Number(note.velocity) || 100), 0) / group.notes.length)
        };
    });
}

function getChordByKey(key) {
    if (!key || key === 'auto') return null;
    const [rootText, templateId] = String(key).split(':');
    const root = Number(rootText);
    const template = CHORD_TEMPLATES.find(item => item.id === templateId);
    if (!Number.isInteger(root) || !template) return null;
    return { root, template, intervals: template.intervals.slice(), label: `${NOTE_NAMES[root]}${template.suffix}` };
}

function getTrackChordGroups(trackId, selectedOnly = true) {
    return groupChordNotes(getGeneratorInputNotes(trackId, selectedOnly));
}

function getDynamicPatternOrder(patternId, count, baseCount = count, seedValue = 1) {
    if (count <= 1) return [0];
    const ascending = Array.from({ length: count }, (_, index) => index);
    const descending = ascending.slice().reverse();
    switch (patternId) {
        case 'down': return descending;
        case 'up-down': return [...ascending, ...descending];
        case 'down-up': return [...descending, ...ascending];
        case 'up-down-no-repeat': return [...ascending, ...descending.slice(1, -1)];
        case 'down-up-no-repeat': return [...descending, ...ascending.slice(1, -1)];
        case 'outside-in': {
            const result = [];
            let left = 0, right = count - 1;
            while (left <= right) {
                result.push(left++);
                if (left <= right) result.push(right--);
            }
            return result;
        }
        case 'inside-out': {
            const result = [];
            let left = Math.floor((count - 1) / 2), right = left + (count % 2 === 0 ? 1 : 0);
            while (left >= 0 || right < count) {
                if (left >= 0) result.push(left--);
                if (right < count) result.push(right++);
            }
            return result;
        }
        case 'random': {
            const result = ascending.slice();
            let seed = (Math.abs(Math.floor(Number(seedValue) || 1)) + count * 7919) >>> 0;
            for (let i = result.length - 1; i > 0; i--) {
                seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                const j = seed % (i + 1);
                [result[i], result[j]] = [result[j], result[i]];
            }
            return result;
        }
        case 'octave-jump': {
            const result = [];
            const octaveCount = Math.ceil(count / Math.max(1, baseCount));
            for (let noteIndex = 0; noteIndex < baseCount; noteIndex++) {
                for (let octave = 0; octave < octaveCount; octave++) {
                    const index = octave * baseCount + noteIndex;
                    if (index < count) result.push(index);
                }
            }
            return result;
        }
        case 'wide-up': return ascending.flatMap((_, index) => index % 2 === 0 ? [index] : []).concat(ascending.filter((_, index) => index % 2 === 1));
        case 'wide-down': return descending.filter((_, index) => index % 2 === 0).concat(descending.filter((_, index) => index % 2 === 1));
        case 'skip-up': return [...ascending.filter((_, index) => index % 2 === 0), ...ascending.filter((_, index) => index % 2 === 1)];
        case 'skip-down': return [...descending.filter((_, index) => index % 2 === 0), ...descending.filter((_, index) => index % 2 === 1)];
        case 'as-played': return ascending;
        default: return ascending;
    }
}

function getPatternPitchIndex(pattern, stepIndex, pitchCount, baseCount = pitchCount, seedValue = 1) {
    if (pattern.type === 'dynamic') {
        const order = getDynamicPatternOrder(pattern.id, pitchCount, baseCount, seedValue);
        return order[stepIndex % Math.max(1, order.length)] ?? 0;
    }
    const sequence = pattern.sequence || [0];
    let index = sequence[stepIndex % sequence.length];
    if (pattern.id === 'chord-pulse') return -3;
    if (index <= -2) return index;
    if (index < 0) return pitchCount - 1;
    return mod(index, pitchCount);
}

function getAdjacentChordTone(pitch, pitches, direction) {
    const options = [];
    const pcs = unique(pitches.map(value => mod(value, 12)));
    for (let candidate = 0; candidate <= 127; candidate++) {
        if (!pcs.includes(mod(candidate, 12))) continue;
        if (direction > 0 && candidate > pitch && candidate <= pitch + 24) options.push(candidate);
        if (direction < 0 && candidate < pitch && candidate >= pitch - 24) options.push(candidate);
    }
    if (!options.length) return clamp(pitch + direction * 12, 0, 127);
    return direction > 0 ? Math.min(...options) : Math.max(...options);
}

export function generateArpeggio(notes, options = {}) {
    const groups = groupChordNotes(notes);
    const pattern = ARPEGGIO_PATTERNS.find(item => item.id === options.pattern) || ARPEGGIO_PATTERNS[0];
    const stepTicks = STEP_TICKS[options.step] || 24;
    const octaveCount = clamp(Number(options.octaves) || 1, 1, 4);
    const octaveShift = clamp(Number(options.octaveShift) || 0, -2, 2);
    const gate = clamp(Number(options.gate) || 85, 10, 100) / 100;
    const velocityMode = options.velocityMode || 'follow';
    const fixedVelocity = clamp(Number(options.velocity) || 100, 1, 127);
    const mainNotes = [];
    const upperNotes = [];
    const lowerNotes = [];
    let generatedSteps = 0;

    groups.forEach(group => {
        const basePitches = group.pitches;
        if (!basePitches.length) return;
        const expanded = [];
        for (let octave = 0; octave < octaveCount; octave++) {
            basePitches.forEach(pitch => {
                const candidate = pitch + octaveShift * 12 + octave * 12;
                if (candidate >= 0 && candidate <= 127) expanded.push(candidate);
            });
        }
        const pitchPool = unique(expanded).sort((a, b) => a - b);
        if (!pitchPool.length) return;
        const groupEnd = Math.max(group.start + 1, group.end);
        let cursor = group.start;
        let stepIndex = 0;
        while (cursor < groupEnd && stepIndex < 2048 && generatedSteps < 8000) {
            let pitchIndex;
            if (pattern.id === 'as-played') {
                const inputOrder = unique(group.notes.slice().sort((a, b) => Number(a.id || 0) - Number(b.id || 0)).map(note => Number(note.pitch) + octaveShift * 12).filter(pitch => pitch >= 0 && pitch <= 127));
                const playedOrder = [];
                for (let octave = 0; octave < octaveCount; octave++) {
                    inputOrder.forEach(pitch => {
                        const targetPitch = pitch + octave * 12;
                        const index = pitchPool.indexOf(targetPitch);
                        if (index >= 0) playedOrder.push(index);
                    });
                }
                const order = playedOrder.length ? playedOrder : pitchPool.map((_, index) => index);
                pitchIndex = order[stepIndex % order.length];
            } else {
                pitchIndex = getPatternPitchIndex(pattern, stepIndex, pitchPool.length, basePitches.length, group.start + basePitches.reduce((sum, pitch) => sum + pitch, 0));
            }
            const detectedChord = detectChord(basePitches)[0];
            const rootPitch = detectedChord
                ? pitchPool.find(value => mod(value, 12) === detectedChord.root) ?? pitchPool[0]
                : pitchPool[0];
            const fifthPitch = detectedChord
                ? pitchPool.find(value => mod(value, 12) === mod(detectedChord.root + 7, 12)) ?? pitchPool[pitchPool.length - 1]
                : pitchPool[pitchPool.length - 1];
            let pitch = pitchIndex === -2
                ? clamp(pitchPool[0] - 12, 0, 127)
                : pitchIndex === -3
                    ? pitchPool[0]
                    : pitchIndex === -4
                        ? fifthPitch
                        : pitchIndex === -5
                            ? rootPitch
                            : pitchPool[clamp(pitchIndex, 0, pitchPool.length - 1)];
            if (pattern.id === 'one-five-eight-five' && pattern.octavePattern?.[stepIndex % pattern.octavePattern.length]) {
                pitch = clamp(pitch + 12, 0, 127);
            }
            const duration = Math.max(1, Math.min(groupEnd - cursor, Math.round(stepTicks * gate)));
            const matchingInput = group.notes.find(inputNote => mod(Number(inputNote.pitch), 12) === mod(pitch, 12));
            const inputVelocity = clamp(Math.round(Number(matchingInput?.velocity ?? group.velocity)), 1, 127);
            let velocity = velocityMode === 'fixed' ? fixedVelocity : inputVelocity;
            if (velocityMode === 'accent') velocity = clamp(inputVelocity + (stepIndex % 4 === 0 ? 18 : -8), 1, 127);
            const note = { tick: cursor, duration, pitch, velocity, muted: false, selected: false };
            const chordPulse = pattern.id === 'chord-pulse';
            const notesForStep = chordPulse
                ? pitchPool.map(chordPitch => ({ ...note, pitch: chordPitch }))
                : [note];
            notesForStep.forEach(stepNote => {
                mainNotes.push(stepNote);
                if (options.upper) upperNotes.push({ ...stepNote, pitch: getAdjacentChordTone(stepNote.pitch, basePitches, 1), velocity: clamp(Math.round(velocity * 0.82), 1, 127) });
                if (options.lower) lowerNotes.push({ ...stepNote, pitch: getAdjacentChordTone(stepNote.pitch, basePitches, -1), velocity: clamp(Math.round(velocity * 0.82), 1, 127) });
            });
            cursor += stepTicks;
            stepIndex++;
            generatedSteps++;
        }
    });
    return { mainNotes, upperNotes, lowerNotes, groupCount: groups.length };
}

function baseRootPitch(root, pitches) {
    const lowest = Math.min(...pitches);
    return lowest - mod(lowest - root, 12);
}

function buildVoicingOffsets(chord, preset, customText) {
    const intervals = chord.intervals.slice().sort((a, b) => a - b);
    const definition = VOICING_PRESETS.find(item => item.id === preset);
    const generator = definition?.generator || { type: 'close' };

    switch (generator.type) {
        case 'alternate-octave':
            return intervals.map((value, index) => value + (index % 2 === 1 ? 12 : 0)).sort((a, b) => a - b);
        case 'spread-octave':
            return intervals.map((value, index) => value + index * 12).sort((a, b) => a - b);
        case 'drop': {
            const values = intervals.slice();
            const voiceFromTop = Math.max(1, Number(generator.voiceFromTop) || 1);
            const minimumVoices = Math.max(1, Number(generator.minimumVoices) || 1);
            if (values.length >= minimumVoices) {
                values[values.length - voiceFromTop] -= 12;
            } else if (values.length === 3 && Number.isInteger(generator.fallbackIndex)) {
                values[generator.fallbackIndex] -= 12;
            }
            return values.sort((a, b) => a - b);
        }
        case 'shell': {
            const third = intervals.find(value => value === 3 || value === 4);
            const seventh = intervals.find(value => [9, 10, 11].includes(value));
            return [0, third ?? intervals[1], seventh ?? intervals[2]]
                .filter((value, index, arr) => value !== undefined && arr.indexOf(value) === index)
                .sort((a, b) => a - b);
        }
        case 'rootless':
            return intervals.filter(value => value !== 0).length ? intervals.filter(value => value !== 0) : intervals;
        case 'fixed':
            return (generator.intervals || [0, 7, 12]).slice().sort((a, b) => a - b);
        case 'octave-stack':
            return unique([0, ...intervals, ...(generator.intervals || [12, 24])]).sort((a, b) => a - b);
        case 'custom': {
            const parsed = String(customText || '').split(/[，,\s]+/).map(value => Number(value)).filter(value => Number.isFinite(value));
            const clean = parsed.map(value => clamp(Math.round(value), -24, 36)).slice(0, 12);
            return clean.length ? clean.sort((a, b) => a - b) : intervals;
        }
        case 'close':
        default:
            return intervals;
    }
}

function fitVoiceToRegister(pitch, minPitch, maxPitch, referencePitch = null) {
    const candidates = [];
    for (let octave = -5; octave <= 5; octave++) {
        const value = pitch + octave * 12;
        if (value < minPitch || value > maxPitch || value < 0 || value > 127) continue;
        candidates.push(value);
    }
    if (!candidates.length) return null;
    if (referencePitch == null) return candidates.sort((a, b) => Math.abs(a - pitch) - Math.abs(b - pitch))[0];
    return candidates.sort((a, b) => Math.abs(a - referencePitch) - Math.abs(b - referencePitch))[0];
}

export function generateVoicings(notes, options = {}, chordOverrides = {}) {
    const groups = groupChordNotes(notes);
    const preset = options.preset || 'close';
    const rawLow = Number(options.lowest ?? 36);
    const rawHigh = Number(options.highest ?? 96);
    const low = clamp(Number.isFinite(rawLow) ? rawLow : 36, 0, 120);
    const high = clamp(Number.isFinite(rawHigh) ? rawHigh : 96, low + 1, 127);
    const smooth = Boolean(options.smooth);
    const result = [];
    let previousPitches = [];

    groups.forEach((group, index) => {
        if (group.pitches.length < 2) return;
        const detected = detectChord(group.pitches);
        const override = chordOverrides[index];
        const chord = getChordByKey(override) || detected[0];
        if (!chord) return;
        const rootPitch = baseRootPitch(chord.root, group.pitches);
        const offsets = buildVoicingOffsets(chord, preset, options.customIntervals);
        let pitches = offsets
            .map(offset => rootPitch + offset)
            .sort((a, b) => a - b)
            .map((pitch, voiceIndex) => fitVoiceToRegister(
                pitch,
                low,
                high,
                smooth && previousPitches[voiceIndex] != null ? previousPitches[voiceIndex] : null
            ))
            .filter(Number.isFinite);
        pitches = unique(pitches).sort((a, b) => a - b);
        if (!pitches.length) return;
        pitches.forEach(pitch => result.push({
            tick: group.start,
            duration: group.duration,
            pitch: clamp(Math.round(pitch), 0, 127),
            velocity: group.velocity,
            muted: false,
            selected: false
        }));
        previousPitches = pitches;
    });
    return { notes: result, groups };
}

function makeTrackColor(index, usedColors = new Set(STATE.tracks.map(track => track.color))) {
    return TRACK_COLORS_PALETTE.find(color => !usedColors.has(color.fill)) || TRACK_COLORS_PALETTE[index % TRACK_COLORS_PALETTE.length];
}

function makeGeneratedTrack(name, notes, sourceTrack, id, colorIndex, usedColors, midiChannel) {
    const color = makeTrackColor(colorIndex, usedColors);
    usedColors.add(color.fill);
    return {
        id,
        name,
        color: color.fill,
        borderColor: color.border,
        notes: notes.map(note => ({
            id: STATE.nextNoteId++,
            tick: Math.max(0, Math.round(note.tick)),
            duration: Math.max(1, Math.round(note.duration)),
            pitch: clamp(Math.round(note.pitch), 0, 127),
            velocity: clamp(Math.round(note.velocity ?? 100), 1, 127),
            muted: Boolean(note.muted),
            selected: false
        })),
        panEvents: [],
        pitchBendEvents: [],
        pitchBendRange: sourceTrack?.pitchBendRange ?? 2,
        pitchBendViewRange: 2,
        pitchBendViewCenter: 0,
        trackType: 'melodic',
        midiChannel,
        volume: sourceTrack?.volume ?? 1,
        transpose: 0,
        waveform: sourceTrack?.waveform || 'sawtooth',
        attack: sourceTrack?.attack ?? 0.0001,
        decay: sourceTrack?.decay ?? 0.1,
        sustain: sourceTrack?.sustain ?? 0.75,
        release: sourceTrack?.release ?? 0.005,
        swing: 0,
        swingDivision: sourceTrack?.swingDivision ?? 16,
        isMuted: false,
        isSoloed: false,
        linkedTo: null
    };
}

function applyGeneratedTracks(definitions, sourceTrack) {
    const nonEmpty = definitions.filter(item => item.notes?.length);
    if (!nonEmpty.length) return [];
    if (nonEmpty.reduce((sum, item) => sum + item.notes.length, 0) > 10000) {
        throw new Error('Generation exceeds the 10,000-note safety limit. Narrow the input range or reduce the pattern length.');
    }
    const firstId = STATE.tracks.length ? Math.max(...STATE.tracks.map(track => track.id)) + 1 : 1;
    const usedColors = new Set(STATE.tracks.map(track => track.color));
    const usedChannels = new Set(STATE.tracks.filter(track => track.linkedTo == null).map(track => Number(track.midiChannel)).filter(Number.isInteger));
    const created = nonEmpty.map((definition, index) => {
        const channel = MIDI_MELODIC_CHANNELS.find(value => !usedChannels.has(value)) ?? MIDI_MELODIC_CHANNELS[0];
        usedChannels.add(channel);
        return makeGeneratedTrack(definition.name, definition.notes, sourceTrack, firstId + index, index, usedColors, channel);
    });
    STATE.tracks.push(...created);
    STATE.selectedTrackIds.clear();
    created.forEach(track => STATE.selectedTrackIds.add(track.id));
    STATE.activeTrackId = created[0].id;
    saveHistory(`Generate ${created.map(track => track.name).join(', ')}`);
    return created;
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function getTrackOptions(selectedId, includeNone = false) {
    const options = includeNone ? ['<option value="">None</option>'] : [];
    STATE.tracks.forEach(track => {
        options.push(`<option value="${track.id}" ${track.id === Number(selectedId) ? 'selected' : ''}>${escapeHtml(track.name)}</option>`);
    });
    return options.join('');
}

function getKeyOptions(selected = 'auto') {
    const options = ['<option value="auto">Auto detect</option>'];
    for (let root = 0; root < 12; root++) {
        options.push(`<option value="${root}:major" ${selected === `${root}:major` ? 'selected' : ''}>${NOTE_NAMES[root]} Major</option>`);
        options.push(`<option value="${root}:minor" ${selected === `${root}:minor` ? 'selected' : ''}>${NOTE_NAMES[root]} Minor</option>`);
    }
    return options.join('');
}

function populateChordResults(container, notes, overrides, onChange) {
    const groups = groupChordNotes(notes);
    if (!groups.length) {
        container.innerHTML = '<div class="music-tool-empty">No notes found in the selected source.</div>';
        return;
    }
    container.innerHTML = groups.slice(0, 80).map((group, index) => {
        const candidates = detectChord(group.pitches);
        if (!candidates.length) return `<div class="music-tool-result-row"><span>${index + 1}. ${group.start} tick</span><span class="music-tool-muted">Not enough notes to identify a chord</span></div>`;
        const selectedValue = overrides[index] || 'auto';
        const optionHtml = [ `<option value="auto">Auto · ${escapeHtml(candidates[0].label)}</option>` ]
            .concat(candidates.slice(0, 5).map(candidate => `<option value="${candidate.root}:${candidate.template.id}" ${selectedValue === `${candidate.root}:${candidate.template.id}` ? 'selected' : ''}>${escapeHtml(candidate.label)} · ${escapeHtml(candidate.template.label)}</option>`)).join('');
        return `<div class="music-tool-result-row"><span>${index + 1}. ${group.start} tick</span><select class="music-chord-override" data-group-index="${index}" aria-label="Chord ${index + 1} candidate">${optionHtml}</select></div>`;
    }).join('');
    container.querySelectorAll('.music-chord-override').forEach(select => select.addEventListener('change', event => {
        const index = Number(event.target.dataset.groupIndex);
        overrides[index] = event.target.value;
        onChange?.();
    }));
    if (groups.length > 80) container.insertAdjacentHTML('beforeend', `<div class="music-tool-muted">Showing the first 80 chord groups. All groups are included when generating.</div>`);
}


function populateHarmonyChordResults(container, groups, overrides, onChange) {
    if (!groups?.length) {
        container.innerHTML = '<div class="music-tool-empty">No chord-reference notes found. Key estimation will use the lead melody only.</div>';
        return;
    }
    container.innerHTML = groups.slice(0, 80).map((group, index) => {
        const options = group.candidates || [];
        if (!options.length) {
            return `<div class="music-tool-result-row harmony-chord-row"><span>${index + 1}. ${group.start}–${group.end}</span><span class="music-tool-muted">${group.pitches.length < 2 ? 'Insufficient notes' : 'Chord unresolved'}</span></div>`;
        }
        const selectedValue = overrides[index] || 'auto';
        const autoLabel = `Auto · ${group.label}${group.recognized ? ` · Fit ${Math.round(group.confidence * 100)}` : ' · uncertain'}`;
        const optionHtml = [`<option value="auto">${escapeHtml(autoLabel)}</option>`]
            .concat(options.slice(0, 8).map(candidate => {
                const value = `${candidate.root}:${candidate.template.id}`;
                const selected = selectedValue === value ? 'selected' : '';
                const inversion = candidate.inversion && candidate.inversion !== 'root' ? ` · ${candidate.inversion.replace('inversion-', 'inv. ')}` : '';
                return `<option value="${escapeHtml(value)}" ${selected}>${escapeHtml(candidate.label)}${escapeHtml(inversion)} · Fit ${Math.round(candidate.confidence * 100)}</option>`;
            })).join('');
        return `<div class="music-tool-result-row harmony-chord-row"><span>${index + 1}. ${group.start}–${group.end}</span><select class="music-harmony-chord-override" data-group-index="${index}" aria-label="Harmony reference chord ${index + 1}">${optionHtml}</select></div>`;
    }).join('');
    container.querySelectorAll('.music-harmony-chord-override').forEach(select => select.addEventListener('change', event => {
        const index = Number(event.target.dataset.groupIndex);
        if (event.target.value === 'auto') delete overrides[index];
        else overrides[index] = event.target.value;
        onChange?.();
    }));
    if (groups.length > 80) container.insertAdjacentHTML('beforeend', '<div class="music-tool-muted">Showing the first 80 chord sections. All sections are included when generating.</div>');
}

export function initMusicTools({ setupTrackPanel, showToast }) {
    const modal = document.getElementById('music-tools-modal');
    if (!modal) return () => {};
    const $ = id => document.getElementById(id);
    const tabs = Array.from(modal.querySelectorAll('[data-music-mode]'));
    const panels = {
        arpeggio: $('music-panel-arpeggio'),
        voicing: $('music-panel-voicing'),
        harmony: $('music-panel-harmony')
    };
    let currentMode = 'arpeggio';
    let defaultTrackId = STATE.activeTrackId;
    let voicingOverrides = {};
    let harmonyChordOverrides = {};
    let previewTimers = [];
    let previewKeys = [];

    initPresetPickers();

    const stopGeneratorPreview = () => {
        previewTimers.forEach(timer => clearTimeout(timer));
        previewTimers = [];
        previewKeys.forEach(key => stopKeyboardVoice(key, true));
        previewKeys = [];
    };

    const setMode = mode => {
        currentMode = panels[mode] ? mode : 'arpeggio';
        tabs.forEach(tab => {
            const active = tab.dataset.musicMode === currentMode;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', String(active));
        });
        Object.entries(panels).forEach(([key, panel]) => { panel.hidden = key !== currentMode; });
        updateSummary();
    };

    const getSourceTrack = () => {
        const selector = currentMode === 'voicing' ? $('voicing-source-track') : $('music-source-track');
        return STATE.tracks.find(track => track.id === Number(selector?.value)) || null;
    };
    const getLeadTrack = () => STATE.tracks.find(track => track.id === Number($('harmony-lead-track').value)) || null;

    const refreshTrackSelects = selectedId => {
        $('music-source-track').innerHTML = getTrackOptions(selectedId);
        $('voicing-source-track').innerHTML = getTrackOptions(selectedId);
        $('harmony-lead-track').innerHTML = getTrackOptions(selectedId);
        const leadId = Number($('harmony-lead-track').value);
        $('harmony-chord-track').innerHTML = '<option value="">None · infer from melody</option>' + STATE.tracks
            .filter(track => track.id !== leadId)
            .map(track => `<option value="${track.id}">${escapeHtml(track.name)}</option>`).join('');
        updateSummary();
    };

    const readArpeggio = () => {
        const source = getSourceTrack();
        const notes = source ? getGeneratorInputNotes(source.id) : [];
        const generated = generateArpeggio(notes, {
            pattern: $('arp-pattern').value,
            octaves: $('arp-octaves').value,
            octaveShift: $('arp-octave-shift').value,
            step: $('arp-step').value,
            gate: $('arp-gate').value,
            velocityMode: $('arp-velocity-mode').value,
            velocity: $('arp-velocity').value,
            upper: $('arp-upper').checked,
            lower: $('arp-lower').checked
        });
        const definitions = [{ name: `${source?.name || 'Track'} Arpeggio`, notes: generated.mainNotes }];
        if ($('arp-upper').checked) definitions.push({ name: `${source?.name || 'Track'} Arp Upper`, notes: generated.upperNotes });
        if ($('arp-lower').checked) definitions.push({ name: `${source?.name || 'Track'} Arp Lower`, notes: generated.lowerNotes });
        return { source, definitions, summary: `${generated.groupCount} chord group(s) · ${generated.mainNotes.length.toLocaleString()} main notes${generated.upperNotes.length ? ` · ${generated.upperNotes.length} upper` : ''}${generated.lowerNotes.length ? ` · ${generated.lowerNotes.length} lower` : ''}` };
    };

    const readVoicing = () => {
        const source = getSourceTrack();
        const notes = source ? getGeneratorInputNotes(source.id) : [];
        const generated = generateVoicings(notes, {
            preset: $('voicing-preset').value,
            lowest: $('voicing-lowest').value,
            highest: $('voicing-highest').value,
            smooth: $('voicing-smooth').checked,
            customIntervals: $('voicing-custom').value
        }, voicingOverrides);
        const definition = { name: `${source?.name || 'Track'} Voicing`, notes: generated.notes };
        return { source, definitions: [definition], groups: generated.groups, summary: `${generated.groups.length} chord group(s) detected · ${generated.notes.length} voiced notes` };
    };

    const readHarmony = () => {
        const source = getLeadTrack();
        const leadNotes = source ? getGeneratorInputNotes(source.id) : [];
        const chordTrackId = $('harmony-chord-track').value;
        const chordNotes = chordTrackId ? getGeneratorInputNotes(chordTrackId, false) : [];
        const generated = generateHarmonies(leadNotes, chordNotes, {
            key: $('harmony-key').value,
            upper: $('harmony-upper').checked,
            lower: $('harmony-lower').checked,
            upperInterval: Number($('harmony-upper-interval').value),
            lowerInterval: Number($('harmony-lower-interval').value),
            velocityRatio: clamp(Number($('harmony-velocity').value) / 100, 0.1, 1.5),
            rangeMode: $('harmony-range-mode').value,
            upperMin: $('harmony-upper-min').value,
            upperMax: $('harmony-upper-max').value,
            lowerMin: $('harmony-lower-min').value,
            lowerMax: $('harmony-lower-max').value,
            voiceLeading: $('harmony-voice-leading').value,
            ppq: STATE.ppq || 96,
            chordOverrides: harmonyChordOverrides
        });
        const definitions = [];
        if ($('harmony-upper').checked) definitions.push({ name: `${source?.name || 'Lead'} Upper Harmony`, notes: generated.upperNotes });
        if ($('harmony-lower').checked) definitions.push({ name: `${source?.name || 'Lead'} Lower Harmony`, notes: generated.lowerNotes });
        const keyLabel = generated.key?.label || 'Key undetermined';
        const recognized = generated.analysis.recognizedChordCount;
        const total = generated.analysis.chordGroupCount;
        return {
            source,
            definitions,
            generated,
            summary: `${leadNotes.length} lead note(s) · ${keyLabel} · ${recognized}/${total} chord section(s) recognized · ${generated.upperNotes.length + generated.lowerNotes.length} harmony note(s)${generated.analysis.skippedEventCount ? ` · ${generated.analysis.skippedEventCount} segment(s) skipped (check voice range)` : ''}`
        };
    };

    const getCurrentResult = () => {
        if (currentMode === 'arpeggio') return readArpeggio();
        if (currentMode === 'voicing') return readVoicing();
        return readHarmony();
    };

    function updateSummary() {
        try {
            const result = getCurrentResult();
            $('music-tool-summary').textContent = result.summary || 'No generated notes.';
            $('music-tool-apply').disabled = !result.definitions.some(item => item.notes?.length);
            if (currentMode === 'voicing') {
                const input = getSourceTrack() ? getGeneratorInputNotes(getSourceTrack().id) : [];
                populateChordResults($('voicing-chord-results'), input, voicingOverrides, updateSummary);
            }
            if (currentMode === 'harmony') {
                const track = getLeadTrack();
                const leadNotes = track ? getGeneratorInputNotes(track.id) : [];
                const chordTrackId = $('harmony-chord-track').value;
                const chordNotes = chordTrackId ? getGeneratorInputNotes(chordTrackId, false) : [];
                const chordGroups = result.generated?.chordGroups || analyzeChordProgression(chordNotes, {
                    ppq: STATE.ppq || 96,
                    overrides: harmonyChordOverrides
                });
                const detected = result.generated?.detectedKeys || inferHarmonyKey(leadNotes, chordGroups);
                const topKeys = detected.slice(0, 3).map(item => `${item.label} (${item.score.toFixed(2)})`).join(' · ');
                const recognized = chordGroups.filter(group => group.recognized).length;
                const keyText = $('harmony-key').value === 'auto'
                    ? (topKeys ? `Key candidates: ${topKeys}` : 'Not enough melodic or harmonic information to estimate a key.')
                    : 'Manual key selected.';
                const chordText = chordTrackId
                    ? `Chord analysis: ${recognized}/${chordGroups.length} sections recognized. Review or correct the chord labels below.`
                    : 'No chord reference selected. The result is estimated from the lead melody; chord-function accuracy cannot be verified.';
                $('harmony-key-hint').textContent = `${keyText} ${chordText}`;
                populateHarmonyChordResults($('harmony-chord-results'), chordGroups, harmonyChordOverrides, updateSummary);
            }
        } catch (error) {
            $('music-tool-summary').textContent = error.message;
            $('music-tool-apply').disabled = true;
        }
    }

    function previewCurrent() {
        stopGeneratorPreview();
        if (STATE.isPlaying || STATE.isRecording || STATE.isCountingIn) {
            showToast('Stop playback and recording before previewing.');
            return;
        }
        let result;
        try { result = getCurrentResult(); } catch (error) { showToast(error.message); return; }
        const source = result.source;
        const notes = result.definitions.flatMap((definition, definitionIndex) => definition.notes.map(note => ({ ...note, definitionIndex })));
        if (!source || !notes.length) { showToast('There are no notes to preview.'); return; }
        const firstTick = Math.min(...notes.map(note => note.tick));
        const tickSeconds = 60 / Math.max(10, Number(STATE.bpm) || 120) / Math.max(1, Number(STATE.ppq) || 96);
        notes.sort((a, b) => a.tick - b.tick || a.definitionIndex - b.definitionIndex);
        notes.slice(0, 72).forEach((note, index) => {
            const key = `music-generator-preview-${index}-${Date.now()}`;
            const startDelay = clamp((note.tick - firstTick) * tickSeconds * 1000, 0, 5000);
            const durationMs = clamp(note.duration * tickSeconds * 1000, 80, 900);
            const startTimer = setTimeout(() => {
                previewKeys.push(key);
                startKeyboardVoice(key, note.pitch - Number(source.transpose || 0), source.id, note.velocity);
                const stopTimer = setTimeout(() => {
                    stopKeyboardVoice(key, false);
                    previewKeys = previewKeys.filter(item => item !== key);
                }, durationMs);
                previewTimers.push(stopTimer);
            }, startDelay);
            previewTimers.push(startTimer);
        });
        showToast('Preview started.');
    }

    function applyCurrent() {
        if (STATE.isPlaying || STATE.isRecording || STATE.isCountingIn) {
            showToast('Stop playback and recording before generating notes.');
            return;
        }
        let result;
        try { result = getCurrentResult(); } catch (error) { showToast(error.message); return; }
        if (!result.source) { showToast('Select a source track.'); return; }
        try {
            const created = applyGeneratedTracks(result.definitions, result.source);
            if (!created.length) { showToast('No notes could be generated. Check the input and settings.'); return; }
            stopGeneratorPreview();
            modal.classList.remove('show');
            setupTrackPanel?.();
            renderAll();
            showToast(`Created ${created.length} track(s).`);
        } catch (error) {
            showToast(error.message);
        }
    }

    $('music-tool-close').addEventListener('click', () => { stopGeneratorPreview(); modal.classList.remove('show'); });
    $('music-tool-cancel').addEventListener('click', () => { stopGeneratorPreview(); modal.classList.remove('show'); });
    $('music-tool-preview').addEventListener('click', previewCurrent);
    $('music-tool-apply').addEventListener('click', applyCurrent);
    tabs.forEach(tab => tab.addEventListener('click', () => { stopGeneratorPreview(); setMode(tab.dataset.musicMode); }));

    $('music-source-track').addEventListener('change', () => {
        $('voicing-source-track').value = $('music-source-track').value;
        voicingOverrides = {};
        updateSummary();
    });
    $('voicing-source-track').addEventListener('change', () => {
        $('music-source-track').value = $('voicing-source-track').value;
        voicingOverrides = {};
        updateSummary();
    });
    $('harmony-lead-track').addEventListener('change', () => {
        harmonyChordOverrides = {};
        const currentChord = $('harmony-chord-track').value;
        $('harmony-chord-track').innerHTML = '<option value="">None · infer from melody</option>' + STATE.tracks
            .filter(track => track.id !== Number($('harmony-lead-track').value))
            .map(track => `<option value="${track.id}" ${String(track.id) === currentChord ? 'selected' : ''}>${escapeHtml(track.name)}</option>`).join('');
        updateSummary();
    });
    $('harmony-chord-track').addEventListener('change', () => {
        harmonyChordOverrides = {};
        updateSummary();
    });
    $('harmony-range-mode').addEventListener('change', () => {
        $('harmony-manual-range-wrap').hidden = $('harmony-range-mode').value !== 'manual';
        updateSummary();
    });
    $('voicing-preset').addEventListener('change', () => {
        $('voicing-custom-wrap').hidden = $('voicing-preset').value !== 'custom';
        updateSummary();
    });
    $('harmony-key').addEventListener('change', updateSummary);
    $('harmony-key-mode').addEventListener('change', () => {
        $('harmony-key').disabled = $('harmony-key-mode').value !== 'manual';
        $('harmony-key').value = $('harmony-key-mode').value === 'auto' ? 'auto' : '0:major';
        updateSummary();
    });
    modal.querySelectorAll('input, select').forEach(control => {
        if (['music-source-track', 'voicing-source-track', 'harmony-lead-track', 'harmony-chord-track', 'harmony-range-mode', 'voicing-preset', 'harmony-key', 'harmony-key-mode'].includes(control.id)) return;
        control.addEventListener('change', updateSummary);
        control.addEventListener('input', () => {
            if (control.type === 'range' || control.type === 'number' || control.type === 'text') updateSummary();
        });
    });
    $('arp-velocity-mode').addEventListener('change', () => { $('arp-velocity-wrap').hidden = $('arp-velocity-mode').value !== 'fixed'; updateSummary(); });
    $('music-tools-modal')?.addEventListener('click', event => {
        if (event.target === modal) { stopGeneratorPreview(); modal.classList.remove('show'); }
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && modal.classList.contains('show')) {
            stopGeneratorPreview();
            modal.classList.remove('show');
        }
    });

    function openMusicTools(trackId = STATE.activeTrackId, mode = 'arpeggio') {
        if (STATE.isPlaying || STATE.isRecording || STATE.isCountingIn) {
            showToast('Stop playback and recording before opening music generation tools.');
            return;
        }
        defaultTrackId = STATE.tracks.some(track => track.id === Number(trackId)) ? Number(trackId) : STATE.activeTrackId;
        voicingOverrides = {};
        harmonyChordOverrides = {};
        refreshTrackSelects(defaultTrackId);
        setMode(mode);
        $('voicing-custom-wrap').hidden = $('voicing-preset').value !== 'custom';
        $('arp-velocity-wrap').hidden = $('arp-velocity-mode').value !== 'fixed';
        $('harmony-key').disabled = $('harmony-key-mode').value !== 'manual';
        $('harmony-manual-range-wrap').hidden = $('harmony-range-mode').value !== 'manual';
        modal.classList.add('show');
    }

    $('harmony-key').innerHTML = getKeyOptions('auto');
    updateSummary();
    return openMusicTools;
}
