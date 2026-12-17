const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const mod = (value, divisor) => ((value % divisor) + divisor) % divisor;
const unique = values => [...new Set(values)];

export const CHORD_TEMPLATES = [
    { id: 'maj', suffix: '', label: 'Major', intervals: [0, 4, 7], quality: 'major' },
    { id: 'min', suffix: 'm', label: 'Minor', intervals: [0, 3, 7], quality: 'minor' },
    { id: 'dim', suffix: 'dim', label: 'Diminished', intervals: [0, 3, 6], quality: 'diminished' },
    { id: 'aug', suffix: 'aug', label: 'Augmented', intervals: [0, 4, 8], quality: 'augmented' },
    { id: 'sus2', suffix: 'sus2', label: 'Suspended 2', intervals: [0, 2, 7], quality: 'suspended' },
    { id: 'sus4', suffix: 'sus4', label: 'Suspended 4', intervals: [0, 5, 7], quality: 'suspended' },
    { id: '5', suffix: '5', label: 'Power chord', intervals: [0, 7], quality: 'power' },
    { id: '6', suffix: '6', label: 'Sixth', intervals: [0, 4, 7, 9], quality: 'major' },
    { id: 'm6', suffix: 'm6', label: 'Minor sixth', intervals: [0, 3, 7, 9], quality: 'minor' },
    { id: '7', suffix: '7', label: 'Dominant seventh', intervals: [0, 4, 7, 10], quality: 'dominant7' },
    { id: 'maj7', suffix: 'maj7', label: 'Major seventh', intervals: [0, 4, 7, 11], quality: 'major7' },
    { id: 'm7', suffix: 'm7', label: 'Minor seventh', intervals: [0, 3, 7, 10], quality: 'minor7' },
    { id: 'mMaj7', suffix: 'm(maj7)', label: 'Minor major seventh', intervals: [0, 3, 7, 11], quality: 'minorMajor7' },
    { id: 'm7b5', suffix: 'm7♭5', label: 'Half-diminished', intervals: [0, 3, 6, 10], quality: 'halfDiminished' },
    { id: 'dim7', suffix: 'dim7', label: 'Diminished seventh', intervals: [0, 3, 6, 9], quality: 'diminished7' },
    { id: 'add9', suffix: 'add9', label: 'Add nine', intervals: [0, 2, 4, 7], quality: 'major' },
    { id: 'madd9', suffix: 'm(add9)', label: 'Minor add nine', intervals: [0, 2, 3, 7], quality: 'minor' },
    { id: '9', suffix: '9', label: 'Ninth', intervals: [0, 2, 4, 7, 10], quality: 'dominant7' },
    { id: 'maj9', suffix: 'maj9', label: 'Major ninth', intervals: [0, 2, 4, 7, 11], quality: 'major7' },
    { id: 'm9', suffix: 'm9', label: 'Minor ninth', intervals: [0, 2, 3, 7, 10], quality: 'minor7' }
];

function normalizePitches(pitches) {
    return (pitches || [])
        .map(value => Number(value))
        .filter(Number.isFinite)
        .map(value => clamp(Math.round(value), 0, 127));
}

/**
 * Returns ranked chord interpretations. The confidence value is a heuristic
 * ranking aid, not a statistical probability.
 */
export function detectChord(pitches) {
    const pitchList = normalizePitches(pitches);
    const pcs = unique(pitchList.map(pitch => mod(pitch, 12))).sort((a, b) => a - b);
    if (pcs.length < 2) return [];

    const bassPitch = Math.min(...pitchList);
    const bassPc = mod(bassPitch, 12);
    const candidates = [];

    for (let root = 0; root < 12; root++) {
        for (const template of CHORD_TEMPLATES) {
            const expected = template.intervals.map(interval => mod(root + interval, 12));
            const matchedPcs = expected.filter(pc => pcs.includes(pc));
            const missingPcs = expected.filter(pc => !pcs.includes(pc));
            const extraPcs = pcs.filter(pc => !expected.includes(pc));
            const precision = matchedPcs.length / Math.max(1, pcs.length);
            const recall = matchedPcs.length / Math.max(1, expected.length);
            const bassInterval = mod(bassPc - root, 12);
            const bassIsChordTone = expected.includes(bassPc);
            const bassIsRoot = bassPc === root;
            const bassBonus = bassIsRoot ? 1.35 : bassIsChordTone ? 0.35 : -0.8;
            const score = matchedPcs.length * 3.2 - missingPcs.length * 1.45 - extraPcs.length * 2.15 + bassBonus;
            const inversionIndex = template.intervals.findIndex(interval => mod(root + interval, 12) === bassPc);
            const inversion = inversionIndex === 0 ? 'root' : inversionIndex > 0 ? `inversion-${inversionIndex}` : 'nonchord-bass';
            candidates.push({
                root,
                template,
                score,
                matched: matchedPcs.length,
                missing: missingPcs.length,
                extra: extraPcs.length,
                precision,
                recall,
                label: `${NOTE_NAMES[root]}${template.suffix}${!bassIsRoot ? `/${NOTE_NAMES[bassPc]}` : ''}`,
                rootLabel: `${NOTE_NAMES[root]}${template.suffix}`,
                intervals: template.intervals.slice(),
                pitchClasses: expected,
                observedPitchClasses: pcs,
                bassPitch,
                bassPc,
                bassIsRoot,
                bassInterval,
                inversion,
                matchedPitchClasses: matchedPcs
            });
        }
    }

    candidates.sort((a, b) => b.score - a.score || b.precision - a.precision || b.recall - a.recall || a.label.localeCompare(b.label));
    const secondScore = candidates[1]?.score ?? (candidates[0]?.score ?? 0);
    return candidates.slice(0, 8).map((candidate, index) => {
        const margin = Math.max(0, candidate.score - (candidates[index + 1]?.score ?? candidate.score));
        const confidence = clamp(
            candidate.precision * 0.38 + candidate.recall * 0.38 + clamp((candidate.score - secondScore) / 5, 0, 1) * 0.18 + (candidate.bassIsRoot ? 0.06 : 0),
            0,
            1
        );
        return {
            ...candidate,
            confidence,
            margin,
            isBest: index === 0
        };
    });
}

export function chordFromOverride(value) {
    if (!value || value === 'auto') return null;
    const [rootText, templateId] = String(value).split(':');
    const root = Number(rootText);
    const template = CHORD_TEMPLATES.find(item => item.id === templateId);
    if (!Number.isInteger(root) || root < 0 || root > 11 || !template) return null;
    return {
        root,
        template,
        intervals: template.intervals.slice(),
        pitchClasses: template.intervals.map(interval => mod(root + interval, 12)),
        label: `${NOTE_NAMES[root]}${template.suffix}`,
        confidence: 1,
        manual: true,
        quality: template.quality
    };
}
