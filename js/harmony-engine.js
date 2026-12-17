import { detectChord, chordFromOverride } from './chord-theory.js';

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;
const unique = values => [...new Set(values)];
const noteEnd = note => Math.max(1, Math.round(Number(note.tick) || 0) + Math.max(1, Math.round(Number(note.duration) || 1)));

function normalizeNotes(notes) {
    return (notes || []).filter(note => Number.isFinite(Number(note.pitch)) && Number.isFinite(Number(note.tick)))
        .map(note => ({
            ...note,
            tick: Math.max(0, Math.round(Number(note.tick))),
            duration: Math.max(1, Math.round(Number(note.duration) || 1)),
            pitch: clamp(Math.round(Number(note.pitch)), 0, 127),
            velocity: clamp(Math.round(Number(note.velocity ?? 100)), 1, 127)
        }))
        .sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

/**
 * Converts a block-chord reference track to explicit, non-overlapping chord
 * intervals. Notes that start within onsetTolerance are treated as one chord.
 * A newer chord onset takes precedence over lingering notes from the previous
 * chord. Gaps remain gaps; the previous chord is never extended implicitly.
 */
export function analyzeChordProgression(notes, options = {}) {
    const normalized = normalizeNotes(notes);
    if (!normalized.length) return [];
    const ppq = Math.max(1, Number(options.ppq) || 96);
    const onsetTolerance = Math.max(1, Math.round(options.onsetTolerance ?? ppq / 8));
    const overrides = options.overrides || {};
    const onsetGroups = [];
    let active = null;

    for (const note of normalized) {
        if (!active || note.tick - active.anchorTick > onsetTolerance) {
            active = { anchorTick: note.tick, notes: [] };
            onsetGroups.push(active);
        }
        active.notes.push(note);
    }

    return onsetGroups.map((group, index) => {
        const pitches = unique(group.notes.map(note => note.pitch)).sort((a, b) => a - b);
        const start = Math.min(...group.notes.map(note => note.tick));
        const rawEnd = Math.max(...group.notes.map(noteEnd));
        const nextStart = onsetGroups[index + 1]?.anchorTick ?? Infinity;
        const end = Math.max(start + 1, Math.min(rawEnd, nextStart));
        const candidates = detectChord(pitches);
        const overrideBase = chordFromOverride(overrides[index]);
        const bassPc = pitches.length ? mod(pitches[0], 12) : null;
        const override = overrideBase ? {
            ...overrideBase,
            bassPitch: pitches[0],
            bassPc,
            inversion: (() => {
                const inversionIndex = overrideBase.intervals.findIndex(interval => mod(overrideBase.root + interval, 12) === bassPc);
                return inversionIndex === 0 ? 'root' : inversionIndex > 0 ? `inversion-${inversionIndex}` : 'nonchord-bass';
            })(),
            label: `${NOTE_NAMES[overrideBase.root]}${overrideBase.template.suffix}${bassPc !== overrideBase.root ? `/${NOTE_NAMES[bassPc]}` : ''}`
        } : null;
        const selected = override || candidates[0] || null;
        const confidence = override ? 1 : selected?.confidence ?? 0;
        const recognized = Boolean(selected && confidence >= 0.48);
        const observedPitchClasses = unique(pitches.map(pitch => mod(pitch, 12))).sort((a, b) => a - b);
        const inferredPitchClasses = selected?.pitchClasses || [];
        const useTemplateTones = recognized && confidence >= 0.58;
        const pitchClasses = useTemplateTones ? inferredPitchClasses : observedPitchClasses;
        const structuralPitchClasses = selected
            ? [0, 3, 4, 7, 10, 11].filter(interval => selected.intervals.includes(interval)).map(interval => mod(selected.root + interval, 12))
            : [];
        return {
            index,
            start,
            end,
            duration: end - start,
            notes: group.notes,
            pitches,
            bassPitch: pitches[0],
            bassPc: pitches.length ? mod(pitches[0], 12) : null,
            observedPitchClasses,
            pitchClasses,
            structuralPitchClasses,
            candidates,
            chord: selected,
            label: selected?.label || 'Unrecognized',
            confidence,
            recognized,
            manual: Boolean(override)
        };
    }).filter(group => group.end > group.start);
}

function getScale(key) {
    return key?.mode === 'minor' ? MINOR_SCALE : MAJOR_SCALE;
}

function keyProfileCorrelation(histogram, profile, root) {
    const mean = histogram.reduce((sum, value) => sum + value, 0) / 12;
    const centered = histogram.map(value => value - mean);
    const rotated = profile.map((_, index) => profile[mod(index - root, 12)]);
    const profileMean = rotated.reduce((sum, value) => sum + value, 0) / 12;
    const p = rotated.map(value => value - profileMean);
    const numerator = p.reduce((sum, value, index) => sum + value * centered[index], 0);
    const denA = Math.sqrt(p.reduce((sum, value) => sum + value * value, 0));
    const denB = Math.sqrt(centered.reduce((sum, value) => sum + value * value, 0));
    return denA && denB ? numerator / (denA * denB) : 0;
}

function triadQualityForDegree(mode, degree) {
    if (mode === 'major') return ['major', 'minor', 'minor', 'major', 'major', 'minor', 'diminished'][degree];
    return ['minor', 'diminished', 'major', 'minor', 'minor', 'major', 'major'][degree];
}

function chordKeyCompatibility(candidate, key) {
    if (!candidate || !key) return 0;
    const degree = getScale(key).indexOf(mod(candidate.root - key.root, 12));
    if (degree < 0) return -2.4;
    const expected = triadQualityForDegree(key.mode, degree);
    const quality = candidate.template?.quality || candidate.quality;
    const matches = quality === expected
        || (expected === 'major' && ['major7', 'dominant7'].includes(quality))
        || (expected === 'minor' && ['minor7', 'minorMajor7'].includes(quality))
        || (expected === 'diminished' && ['halfDiminished', 'diminished7'].includes(quality));
    let score = matches ? 1.55 : -1.1;
    if (key.mode === 'major' && degree === 4 && ['major', 'dominant7'].includes(quality)) score += 0.55;
    if (degree === 6 && ['diminished', 'halfDiminished', 'diminished7'].includes(quality)) score += 0.35;
    if (degree === 0 && candidate.root === key.root) score += 0.25;
    return score;
}

function chordTransitionCompatibility(previous, current) {
    if (!previous || !current) return 0;
    const movement = mod(current.root - previous.root, 12);
    let score = [5, 7].includes(movement) ? 0.85
        : [2, 10].includes(movement) ? 0.48
            : [3, 4, 8, 9].includes(movement) ? 0.2
                : movement === 0 ? 0.05
                    : movement === 6 ? -0.5 : -0.15;
    const previousPcs = previous.pitchClasses || [];
    const currentPcs = current.pitchClasses || [];
    const common = previousPcs.filter(pc => currentPcs.includes(pc)).length;
    score += Math.min(3, common) * 0.18;
    if (Number.isFinite(previous.bassPitch) && Number.isFinite(current.bassPitch)) {
        const bassMove = Math.abs(current.bassPitch - previous.bassPitch);
        if (bassMove <= 2) score += 0.28;
        else if (bassMove > 12) score -= 0.22;
    }
    return score;
}

/** Re-ranks ambiguous chord labels using key and neighboring progression context. */
function refineChordProgression(groups, key) {
    if (!groups?.length || !key) return groups || [];
    const rows = groups.map(group => {
        if (group.manual && group.chord) return [group.chord];
        const candidates = (group.candidates || []).slice(0, 8);
        if (!candidates.length) return [null];
        const bestScore = candidates[0].score;
        return candidates.map(candidate => ({
            ...candidate,
            _emission: (candidate.score - bestScore) * 0.62 + chordKeyCompatibility(candidate, key)
        }));
    });
    const scores = [];
    const back = [];
    for (let index = 0; index < rows.length; index++) {
        const currentRow = rows[index];
        const rowScores = [];
        const rowBack = [];
        for (let candidateIndex = 0; candidateIndex < currentRow.length; candidateIndex++) {
            const candidate = currentRow[candidateIndex];
            const emission = candidate?._emission ?? 0;
            if (index === 0) {
                rowScores.push(emission);
                rowBack.push(-1);
                continue;
            }
            let best = -Infinity;
            let bestPrevious = 0;
            const previousRow = rows[index - 1];
            for (let previousIndex = 0; previousIndex < previousRow.length; previousIndex++) {
                const previous = previousRow[previousIndex];
                const transition = chordTransitionCompatibility(previous, candidate) * 0.7;
                const value = scores[index - 1][previousIndex] + transition + emission;
                if (value > best) {
                    best = value;
                    bestPrevious = previousIndex;
                }
            }
            rowScores.push(best);
            rowBack.push(bestPrevious);
        }
        scores.push(rowScores);
        back.push(rowBack);
    }
    let selectedIndex = scores[scores.length - 1].indexOf(Math.max(...scores[scores.length - 1]));
    const selected = Array(groups.length);
    for (let index = groups.length - 1; index >= 0; index--) {
        selected[index] = rows[index][selectedIndex];
        selectedIndex = back[index][selectedIndex];
        if (selectedIndex < 0 && index > 0) selectedIndex = 0;
    }
    return groups.map((group, index) => {
        const candidate = selected[index];
        if (!candidate) return group;
        const pitchClasses = candidate.pitchClasses || group.observedPitchClasses;
        const confidence = group.manual ? 1 : candidate.confidence ?? 0;
        const recognized = Boolean(group.manual || confidence >= 0.48);
        const useTemplateTones = recognized && confidence >= 0.58;
        const structuralPitchClasses = [0, 3, 4, 7, 10, 11]
            .filter(interval => candidate.intervals?.includes(interval))
            .map(interval => mod(candidate.root + interval, 12));
        return {
            ...group,
            chord: candidate,
            label: candidate.label || 'Unrecognized',
            confidence,
            recognized,
            pitchClasses: useTemplateTones ? pitchClasses : group.observedPitchClasses,
            structuralPitchClasses
        };
    });
}

/** Key estimate combines lead pitch-class evidence and chord-progression evidence. */
export function inferHarmonyKey(leadNotes, chordGroups = []) {
    const leadHistogram = Array(12).fill(0);
    const totalLead = normalizeNotes(leadNotes).reduce((sum, note) => {
        const weight = Math.sqrt(note.duration) * (0.65 + note.velocity / 254);
        leadHistogram[mod(note.pitch, 12)] += weight;
        return sum + weight;
    }, 0);
    const chordHistogram = Array(12).fill(0);
    let totalChord = 0;
    for (const group of chordGroups || []) {
        const weight = Math.sqrt(Math.max(1, group.duration));
        const chord = group.chord;
        const pcs = group.recognized && chord?.pitchClasses?.length ? chord.pitchClasses : group.observedPitchClasses || [];
        for (const pc of pcs) chordHistogram[pc] += weight / Math.max(1, pcs.length);
        totalChord += weight;
        if (chord && group.recognized) chordHistogram[chord.root] += weight * 0.35;
    }
    if (totalLead <= 0 && totalChord <= 0) return [];

    const majorProfile = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    const minorProfile = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    const leadNorm = leadHistogram.map(value => totalLead ? value / totalLead : 0);
    const chordHistogramTotal = chordHistogram.reduce((sum, value) => sum + value, 0);
    const chordNorm = chordHistogram.map(value => chordHistogramTotal ? value / chordHistogramTotal : 0);
    const blended = leadNorm.map((value, index) => value * (totalChord ? 0.68 : 1) + chordNorm[index] * (totalChord ? 0.32 : 0));
    const chordRoots = (chordGroups || []).filter(group => group.recognized && group.chord).map(group => ({
        root: group.chord.root,
        quality: group.chord.template?.quality || group.chord.quality,
        weight: Math.sqrt(Math.max(1, group.duration)),
        start: group.start
    }));
    const candidates = [];

    for (let root = 0; root < 12; root++) {
        for (const mode of ['major', 'minor']) {
            const scale = mode === 'minor' ? MINOR_SCALE : MAJOR_SCALE;
            const scalePcs = scale.map(offset => mod(root + offset, 12));
            const profileScore = keyProfileCorrelation(blended, mode === 'minor' ? minorProfile : majorProfile, root);
            const leadFit = totalLead
                ? leadNorm.reduce((sum, value, pc) => sum + (scalePcs.includes(pc) ? value : 0), 0)
                : 0.5;
            const chordFit = totalChord
                ? chordNorm.reduce((sum, value, pc) => sum + (scalePcs.includes(pc) ? value : 0), 0)
                : 0.5;
            let qualityFit = 0.5;
            let qualityWeight = 0;
            for (const chord of chordRoots) {
                const degree = scale.indexOf(mod(chord.root - root, 12));
                if (degree < 0) continue;
                const expectedQuality = triadQualityForDegree(mode, degree);
                const minorDominantAlternative = mode === 'minor' && degree === 4
                    && ['major', 'major7', 'dominant7'].includes(chord.quality);
                const qualityMatches = chord.quality === expectedQuality
                    || (expectedQuality === 'major' && ['major7', 'dominant7'].includes(chord.quality))
                    || (expectedQuality === 'minor' && ['minor7', 'minorMajor7'].includes(chord.quality));
                qualityFit += (qualityMatches ? 1 : minorDominantAlternative ? 0.88 : 0) * chord.weight;
                qualityWeight += chord.weight;
            }
            qualityFit = qualityWeight ? qualityFit / (0.5 + qualityWeight) : 0.5;
            const orderedChords = chordRoots.slice().sort((a, b) => a.start - b.start);
            const lastChord = orderedChords[orderedChords.length - 1];
            const previousChord = orderedChords[orderedChords.length - 2];
            let cadenceBonus = 0.5;
            if (lastChord) {
                cadenceBonus = lastChord.root === root ? 0.86
                    : lastChord.root === mod(root + 9, 12) ? 0.56
                    : lastChord.root === mod(root + 7, 12) ? 0.36
                    : 0.18;
                if (previousChord?.root === mod(root + 7, 12) && lastChord.root === root) cadenceBonus = 1;
                if (orderedChords.length >= 3
                    && orderedChords[orderedChords.length - 3].root === mod(root + 2, 12)
                    && previousChord?.root === mod(root + 7, 12)
                    && lastChord.root === root) cadenceBonus = 1;
            }
            const score = profileScore * 0.32 + leadFit * 0.15 + chordFit * 0.10 + qualityFit * 0.28 + cadenceBonus * 0.15;
            candidates.push({ root, mode, label: `${NOTE_NAMES[root]} ${mode}`, score, profileScore, leadFit, chordFit, qualityFit, cadenceBonus });
        }
    }
    candidates.sort((a, b) => b.score - a.score);
    const range = (candidates[0]?.score ?? 0) - (candidates[candidates.length - 1]?.score ?? 0);
    return candidates.slice(0, 5).map((item, index) => ({
        ...item,
        rank: index + 1,
        relative: range > 1e-9 ? (item.score - candidates[candidates.length - 1].score) / range : 0
    }));
}

function getDiatonicExpectedPitch(pitch, interval, direction, key) {
    if (!key) return pitch + direction * ({ 3: 4, 4: 5, 5: 7, 6: 9 }[interval] || 4);
    const scale = getScale(key);
    let nearest = null;
    for (let octave = -2; octave <= 10; octave++) {
        for (let degree = 0; degree < scale.length; degree++) {
            const candidate = key.root + octave * 12 + scale[degree];
            const distance = Math.abs(candidate - pitch);
            if (!nearest || distance < nearest.distance) nearest = { candidate, octave, degree, distance };
        }
    }
    if (!nearest) return pitch + direction * 4;
    const absoluteDegree = nearest.octave * 7 + nearest.degree + direction * (interval - 1);
    const targetOctave = Math.floor(absoluteDegree / 7);
    const targetDegree = mod(absoluteDegree, 7);
    return key.root + targetOctave * 12 + scale[targetDegree];
}

function getBeatStrength(tick, ppq) {
    const quarter = Math.max(1, ppq);
    const bar = quarter * 4;
    const inBar = mod(tick, bar);
    if (inBar === 0) return 1;
    if (mod(inBar, quarter) === 0) return 0.82;
    if (mod(inBar, quarter / 2) === 0) return 0.48;
    return 0.2;
}

function verticalIntervalScore(semitones) {
    const interval = mod(Math.abs(semitones), 12);
    if ([3, 4].includes(interval)) return 2.75;
    if ([8, 9].includes(interval)) return 2.45;
    if (interval === 7) return 1.25;
    if (interval === 5) return -0.65;
    if (interval === 0) return -8;
    if ([1, 11].includes(interval)) return -3.3;
    if ([2, 10].includes(interval)) return -2.35;
    if (interval === 6) return -3.6;
    return -1.1;
}

function preferredIntervalBonus(pitch, expectedPitch) {
    if (!Number.isFinite(expectedPitch)) return 0;
    const distance = Math.abs(pitch - expectedPitch);
    if (distance === 0) return 3.0;
    if (mod(pitch - expectedPitch, 12) === 0) return Math.max(0.35, 1.15 - Math.floor(distance / 12) * 0.4);
    return 0;
}

function chordClashPenalty(pitchClass, chordPitchClasses, beatStrength) {
    if (!chordPitchClasses?.length) return 0;
    const distances = chordPitchClasses
        .filter(pc => pc !== pitchClass)
        .map(pc => Math.min(mod(pitchClass - pc, 12), mod(pc - pitchClass, 12)));
    const nearest = distances.length ? Math.min(...distances) : 12;
    if (nearest === 1) return 3.1 * beatStrength;
    if (nearest === 2) return 0.55 * beatStrength;
    return 0;
}

function getVoiceBounds(note, direction, settings) {
    if (settings.rangeMode === 'manual') {
        const rawMin = Number(direction > 0 ? settings.upperMin : settings.lowerMin);
        const rawMax = Number(direction > 0 ? settings.upperMax : settings.lowerMax);
        const min = clamp(Math.round(Number.isFinite(rawMin) ? rawMin : 0), 0, 127);
        const max = clamp(Math.round(Number.isFinite(rawMax) ? rawMax : 127), min, 127);
        return direction > 0
            ? { min: Math.max(min, note.pitch + 2), max }
            : { min, max: Math.min(max, note.pitch - 2) };
    }
    return direction > 0
        ? { min: Math.max(0, note.pitch + 3), max: Math.min(127, note.pitch + 24) }
        : { min: Math.max(0, note.pitch - 24), max: Math.min(127, note.pitch - 3) };
}

function getCandidatePitchList(note, chord, key, direction, preferredInterval, settings, beatStrength) {
    const bounds = getVoiceBounds(note, direction, settings);
    if (bounds.min > bounds.max) return [];
    const expected = getDiatonicExpectedPitch(note.pitch, preferredInterval, direction, key);
    const scalePcs = key ? getScale(key).map(offset => mod(key.root + offset, 12)) : [];
    const chordPcs = chord?.pitchClasses?.length ? chord.pitchClasses : [];
    const observedPcs = chord?.observedPitchClasses?.length ? chord.observedPitchClasses : [];
    const hasReliableChord = Boolean(chord?.recognized && chordPcs.length);
    const candidates = [];

    for (let pitch = bounds.min; pitch <= bounds.max; pitch++) {
        const pc = mod(pitch, 12);
        const isChordTone = chordPcs.includes(pc) || observedPcs.includes(pc);
        const isScaleTone = scalePcs.includes(pc);
        const isStructuralTone = chord?.structuralPitchClasses?.includes(pc) || false;
        const intervalDistance = Math.abs(pitch - note.pitch);
        const beat = beatStrength;
        let score = verticalIntervalScore(intervalDistance) * (0.78 + beat * 0.34);
        score += preferredIntervalBonus(pitch, expected);
        score -= Math.abs(pitch - expected) * (0.13 + beat * 0.07);
        if (isChordTone) score += hasReliableChord ? 2.65 : 0.85;
        else if (hasReliableChord && !isScaleTone) score -= 2.2 + beat * 1.1;
        else if (hasReliableChord && isScaleTone) score -= beat * 0.45;
        if (isStructuralTone) score += 0.65;
        if (isScaleTone) score += 1.0;
        else if (key) score -= 1.6;
        if (hasReliableChord && isScaleTone && !isChordTone) score -= chordClashPenalty(pc, chordPcs, beat);
        if (intervalDistance > 19) score -= (intervalDistance - 19) * 0.2;
        if (intervalDistance < 4) score -= 1.6;
        candidates.push({ pitch, score, isChordTone, isScaleTone, isStructuralTone });
    }

    candidates.sort((a, b) => b.score - a.score || Math.abs(a.pitch - expected) - Math.abs(b.pitch - expected));
    const limit = clamp(Math.round(settings.candidateLimit || 12), 4, 14);
    return candidates.slice(0, limit);
}

function findChordAtTick(groups, tick) {
    let low = 0;
    let high = groups.length - 1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const group = groups[middle];
        if (tick < group.start) high = middle - 1;
        else if (tick >= group.end) low = middle + 1;
        else return group;
    }
    return null;
}

function getCandidateOptions(event, direction, key, settings) {
    const preferred = direction > 0 ? settings.upperInterval : settings.lowerInterval;
    return getCandidatePitchList(event.note, event.chord, key, direction, Number(preferred) || 3, settings, event.beatStrength);
}

function pairScore(leadPitch, upperPitch, lowerPitch, hasUpper, hasLower, beatStrength) {
    if (!hasUpper || !hasLower) return 0;
    if (!(lowerPitch < leadPitch && leadPitch < upperPitch)) return -1000;
    const spacing = upperPitch - lowerPitch;
    let score = verticalIntervalScore(spacing) * 0.5;
    if (spacing < 5) score -= 3.2;
    if (spacing > 12) score -= (spacing - 12) * 0.24;
    if (spacing > 19) score -= (spacing - 19) * 0.45;
    if (mod(spacing, 12) === 0) score -= 3.0;
    if (beatStrength >= 0.75 && [1, 2, 6, 10, 11].includes(mod(spacing, 12))) score -= 1.8;
    return score;
}

function motionScore(previousPitch, currentPitch, previousLead, currentLead, previousChord, currentChord, key) {
    if (previousPitch == null) return 0;
    const movement = currentPitch - previousPitch;
    const distance = Math.abs(movement);
    let score = distance <= 2 ? 0.48 : distance <= 5 ? 0.22 : distance <= 7 ? -0.35 : -0.85 - (distance - 7) * 0.55;
    if (distance === 0 && currentChord?.pitchClasses?.includes(mod(currentPitch, 12))) score += 0.45;

    if (previousLead != null) {
        const leadMovement = currentLead - previousLead;
        const harmonyDirection = Math.sign(movement);
        const leadDirection = Math.sign(leadMovement);
        const previousInterval = mod(Math.abs(previousPitch - previousLead), 12);
        const currentInterval = mod(Math.abs(currentPitch - currentLead), 12);
        if (harmonyDirection && leadDirection && harmonyDirection !== leadDirection) score += 0.32;
        if (movement === 0 && leadMovement !== 0) score += 0.2;
        const perfect = interval => interval === 0 || interval === 7;
        if (harmonyDirection && harmonyDirection === leadDirection && perfect(previousInterval) && perfect(currentInterval)) score -= 4.2;
        if (harmonyDirection && harmonyDirection === leadDirection && previousInterval === currentInterval && [0, 7].includes(currentInterval)) score -= 1.8;
        if (key && mod(previousLead, 12) === mod(key.root + 11, 12) && mod(currentLead, 12) === key.root && Math.abs(movement) <= 2) score += 0.45;
        if (key && mod(previousPitch, 12) === mod(key.root + 11, 12) && mod(currentPitch, 12) === key.root && movement > 0 && movement <= 2) score += 0.75;
    }
    if (previousChord && currentChord && previousChord.start !== currentChord.start) {
        if (currentChord.pitchClasses?.includes(mod(currentPitch, 12))) score += 0.24;
        const previousRoot = previousChord.chord?.root;
        const currentRoot = currentChord.chord?.root;
        const previousIntervals = previousChord.chord?.intervals || [];
        if (Number.isFinite(previousRoot) && Number.isFinite(currentRoot) && previousIntervals.includes(10)
            && currentRoot === mod(previousRoot + 5, 12)) {
            if (mod(previousPitch, 12) === mod(previousRoot + 10, 12) && mod(currentPitch, 12) === mod(currentRoot + 4, 12) && movement < 0 && Math.abs(movement) <= 2) score += 1.15;
            if (mod(previousPitch, 12) === mod(previousRoot + 4, 12) && mod(currentPitch, 12) === currentRoot && movement > 0 && Math.abs(movement) <= 2) score += 1.0;
        }
    }
    return score;
}

function makeEventCombinations(event, key, settings) {
    const upper = settings.upper ? getCandidateOptions(event, 1, key, settings) : [null];
    const lower = settings.lower ? getCandidateOptions(event, -1, key, settings) : [null];
    const combinations = [];
    for (const upperCandidate of upper) {
        for (const lowerCandidate of lower) {
            const upperPitch = upperCandidate?.pitch ?? null;
            const lowerPitch = lowerCandidate?.pitch ?? null;
            if (settings.upper && upperPitch == null) continue;
            if (settings.lower && lowerPitch == null) continue;
            if (settings.upper && settings.lower && !(lowerPitch < event.note.pitch && event.note.pitch < upperPitch)) continue;
            const localScore = (upperCandidate?.score || 0) + (lowerCandidate?.score || 0)
                + pairScore(event.note.pitch, upperPitch, lowerPitch, settings.upper, settings.lower, event.beatStrength);
            combinations.push({ upperPitch, lowerPitch, upperCandidate, lowerCandidate, localScore, event });
        }
    }
    combinations.sort((a, b) => b.localScore - a.localScore);
    return combinations.slice(0, 64);
}

function optimizeVoiceLeading(events, key, settings) {
    const beamWidth = clamp(Math.round(settings.beamWidth || 48), 12, 96);
    let beams = [{ score: 0, previous: null, step: null, lastUpper: null, lastLower: null, lastLead: null, lastChord: null, lastEventEnd: null, allowStepResolution: false }];
    for (const event of events) {
        const phraseGap = Math.max(1, Number(settings.ppq) || 96) * 2;
        if (beams[0]?.lastEventEnd != null && event.tick - beams[0].lastEventEnd > phraseGap) {
            beams = beams.map(beam => ({ ...beam, lastUpper: null, lastLower: null, lastLead: null, lastChord: null, lastEventEnd: null, allowStepResolution: false }));
        }
        const combinations = makeEventCombinations(event, key, settings);
        if (!combinations.length) continue;
        const nextBeams = [];
        const voiceLeadingWeight = settings.voiceLeading === 'independent' ? 0.35 : settings.voiceLeading === 'balanced' ? 0.68 : 1;
        for (const beam of beams) {
            for (const combination of combinations) {
                let transition = 0;
                if (settings.upper) transition += motionScore(beam.lastUpper, combination.upperPitch, beam.lastLead, event.note.pitch, beam.lastChord, event.chord, key) * voiceLeadingWeight;
                if (settings.lower) transition += motionScore(beam.lastLower, combination.lowerPitch, beam.lastLead, event.note.pitch, beam.lastChord, event.chord, key) * voiceLeadingWeight;
                if (beam.allowStepResolution && beam.step) {
                    if (settings.upper && beam.step.upperCandidate && combination.upperCandidate) {
                        const move = Math.abs(combination.upperPitch - beam.lastUpper);
                        if (!beam.step.upperCandidate.isChordTone && combination.upperCandidate.isChordTone && move <= 2) transition += 0.8;
                    }
                    if (settings.lower && beam.step.lowerCandidate && combination.lowerCandidate) {
                        const move = Math.abs(combination.lowerPitch - beam.lastLower);
                        if (!beam.step.lowerCandidate.isChordTone && combination.lowerCandidate.isChordTone && move <= 2) transition += 0.8;
                    }
                }
                if (settings.upper && settings.lower && beam.lastUpper != null && beam.lastLower != null) {
                    const previousSpacing = beam.lastUpper - beam.lastLower;
                    const currentSpacing = combination.upperPitch - combination.lowerPitch;
                    const previousPairInterval = mod(Math.abs(previousSpacing), 12);
                    const currentPairInterval = mod(Math.abs(currentSpacing), 12);
                    const upperMove = combination.upperPitch - beam.lastUpper;
                    const lowerMove = combination.lowerPitch - beam.lastLower;
                    const sameDirection = Math.sign(upperMove) !== 0 && Math.sign(upperMove) === Math.sign(lowerMove);
                    const perfectPairBefore = previousPairInterval === 0 || previousPairInterval === 7;
                    const perfectPairNow = currentPairInterval === 0 || currentPairInterval === 7;
                    if (sameDirection && perfectPairBefore && perfectPairNow) transition -= 3.2;
                    if (Math.sign(previousSpacing - 12) === Math.sign(currentSpacing - 12) && Math.abs(currentSpacing - previousSpacing) > 7) transition -= 0.45;
                }
                nextBeams.push({
                    score: beam.score + combination.localScore + transition,
                    previous: beam,
                    step: combination,
                    lastUpper: combination.upperPitch ?? beam.lastUpper,
                    lastLower: combination.lowerPitch ?? beam.lastLower,
                    lastLead: event.note.pitch,
                    lastChord: event.chord || beam.lastChord,
                    lastEventEnd: event.tick + event.duration,
                    allowStepResolution: true
                });
            }
        }
        const uniqueStates = new Map();
        nextBeams.sort((a, b) => b.score - a.score);
        for (const beam of nextBeams) {
            const keyId = `${beam.lastUpper ?? '-'}:${beam.lastLower ?? '-'}:${beam.lastLead ?? '-'}:${beam.lastChord?.start ?? '-'}`;
            if (!uniqueStates.has(keyId)) uniqueStates.set(keyId, beam);
            if (uniqueStates.size >= beamWidth) break;
        }
        beams = [...uniqueStates.values()];
        if (!beams.length) break;
    }
    let best = beams.sort((a, b) => b.score - a.score)[0];
    const path = [];
    while (best?.step) {
        path.push(best.step);
        best = best.previous;
    }
    return path.reverse();
}

function buildOutputNotes(path, voice, velocityRatio) {
    const notesBySource = new Map();
    for (const item of path) {
        const pitch = voice === 'upper' ? item.upperPitch : item.lowerPitch;
        if (!Number.isFinite(pitch)) continue;
        const note = {
            tick: item.event.tick,
            duration: item.event.duration,
            pitch: clamp(Math.round(pitch), 0, 127),
            velocity: clamp(Math.round(item.event.note.velocity * velocityRatio), 1, 127),
            muted: false,
            selected: false
        };
        const list = notesBySource.get(item.event.sourceIndex) || [];
        const previous = list[list.length - 1];
        if (previous && previous.pitch === note.pitch && previous.tick + previous.duration === note.tick && previous.velocity === note.velocity) {
            previous.duration += note.duration;
        } else {
            list.push(note);
        }
        notesBySource.set(item.event.sourceIndex, list);
    }
    return [...notesBySource.values()].flat().sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

export function generateHarmonies(leadNotes, chordNotes, settings = {}) {
    const ppq = Math.max(1, Number(settings.ppq) || 96);
    const rawChordGroups = analyzeChordProgression(chordNotes, {
        ppq,
        onsetTolerance: settings.chordOnsetTolerance,
        overrides: settings.chordOverrides
    });
    const manualKey = settings.key && settings.key !== 'auto'
        ? (() => {
            const [rootText, mode] = String(settings.key).split(':');
            const root = Number(rootText);
            return Number.isInteger(root) && root >= 0 && root < 12 && ['major', 'minor'].includes(mode)
                ? { root, mode, label: `${NOTE_NAMES[root]} ${mode}`, manual: true }
                : null;
        })()
        : null;
    const initialKeys = inferHarmonyKey(leadNotes, rawChordGroups);
    const contextKey = manualKey || initialKeys[0] || null;
    let chordGroups = refineChordProgression(rawChordGroups, contextKey);
    let detectedKeys = inferHarmonyKey(leadNotes, chordGroups);
    if (!manualKey && detectedKeys[0]) {
        chordGroups = refineChordProgression(chordGroups, detectedKeys[0]);
        detectedKeys = inferHarmonyKey(leadNotes, chordGroups);
    }
    const key = manualKey || detectedKeys[0] || null;
    const normalizedSettings = {
        upper: Boolean(settings.upper),
        lower: Boolean(settings.lower),
        upperInterval: Number(settings.upperInterval) || 3,
        lowerInterval: Number(settings.lowerInterval) || 3,
        velocityRatio: clamp(Number(settings.velocityRatio) || 0.85, 0.1, 1.5),
        rangeMode: settings.rangeMode === 'manual' ? 'manual' : 'auto',
        upperMin: settings.upperMin,
        upperMax: settings.upperMax,
        lowerMin: settings.lowerMin,
        lowerMax: settings.lowerMax,
        candidateLimit: settings.candidateLimit,
        beamWidth: settings.beamWidth,
        voiceLeading: settings.voiceLeading || 'smooth',
        ppq
    };
    if (!normalizedSettings.upper && !normalizedSettings.lower) {
        return {
            upperNotes: [], lowerNotes: [], key, detectedKeys, chordGroups,
            analysis: {
                eventCount: 0,
                leadNoteCount: normalizeNotes(leadNotes).length,
                recognizedChordCount: chordGroups.filter(group => group.recognized).length,
                unresolvedChordCount: chordGroups.filter(group => !group.recognized).length,
                chordGroupCount: chordGroups.length,
                optimizedEventCount: 0,
                skippedEventCount: 0,
                keyConfidence: detectedKeys[0]?.score ?? null,
                manualKey: Boolean(manualKey),
                optimizer: 'beam-search',
                beamWidth: clamp(Math.round(settings.beamWidth || 48), 12, 96)
            }
        };
    }
    const normalizedLead = normalizeNotes(leadNotes);
    const events = [];
    let firstRelevantChord = 0;
    normalizedLead.forEach((note, sourceIndex) => {
        const start = note.tick;
        const end = noteEnd(note);
        const boundaries = [start, end];
        while (firstRelevantChord < chordGroups.length && chordGroups[firstRelevantChord].end <= start) firstRelevantChord++;
        for (let chordIndex = firstRelevantChord; chordIndex < chordGroups.length && chordGroups[chordIndex].start < end; chordIndex++) {
            const group = chordGroups[chordIndex];
            if (group.start > start && group.start < end) boundaries.push(group.start);
            if (group.end > start && group.end < end) boundaries.push(group.end);
        }
        const points = unique(boundaries).sort((a, b) => a - b);
        for (let index = 0; index < points.length - 1; index++) {
            const segmentStart = points[index];
            const segmentEnd = points[index + 1];
            if (segmentEnd <= segmentStart) continue;
            events.push({
                note,
                sourceIndex,
                tick: segmentStart,
                duration: segmentEnd - segmentStart,
                chord: findChordAtTick(chordGroups, segmentStart),
                beatStrength: getBeatStrength(segmentStart, ppq)
            });
        }
    });
    events.sort((a, b) => a.tick - b.tick || a.sourceIndex - b.sourceIndex);
    const path = optimizeVoiceLeading(events, key, normalizedSettings);
    const upperNotes = normalizedSettings.upper ? buildOutputNotes(path, 'upper', normalizedSettings.velocityRatio) : [];
    const lowerNotes = normalizedSettings.lower ? buildOutputNotes(path, 'lower', normalizedSettings.velocityRatio) : [];
    const analysis = {
        eventCount: events.length,
        leadNoteCount: normalizedLead.length,
        recognizedChordCount: chordGroups.filter(group => group.recognized).length,
        unresolvedChordCount: chordGroups.filter(group => !group.recognized).length,
        chordGroupCount: chordGroups.length,
        optimizedEventCount: path.length,
        skippedEventCount: Math.max(0, events.length - path.length),
        keyConfidence: detectedKeys[0]?.score ?? null,
        manualKey: Boolean(manualKey),
        optimizer: 'beam-search',
        beamWidth: clamp(Math.round(settings.beamWidth || 48), 12, 96)
    };
    return { upperNotes, lowerNotes, key, detectedKeys, chordGroups, analysis };
}
