/** Shared, non-destructive timing transforms used by playback and MIDI export. */
export function getSwingOffsetTicks(noteStartTick, ppq, swing = 0, division = 16) {
    const ticksPerQuarter = Number(ppq);
    const amount = Math.max(0, Math.min(100, Number(swing) || 0));
    const denominator = [4, 8, 16, 32, 64].includes(Number(division)) ? Number(division) : 16;
    if (!Number.isFinite(ticksPerQuarter) || ticksPerQuarter <= 0 || amount <= 0) return 0;

    // One swing pair consists of two equal notes of the selected denominator.
    // The second note is delayed toward a 2:1 triplet ratio at 100% swing.
    const subdivisionTicks = ticksPerQuarter * 4 / denominator;
    if (!Number.isFinite(subdivisionTicks) || subdivisionTicks <= 0) return 0;
    const pairTicks = subdivisionTicks * 2;
    const positionInPair = ((Number(noteStartTick) % pairTicks) + pairTicks) % pairTicks;
    if (Math.abs(positionInPair - subdivisionTicks) > 1e-6) return 0;

    return Math.round((subdivisionTicks / 3) * (amount / 100));
}

export function getSwingNoteTiming(note, track, ppq) {
    const startTick = Math.max(0, Number(note?.tick) || 0);
    const duration = Math.max(1, Number(note?.duration) || 1);
    const offset = getSwingOffsetTicks(startTick, ppq, track?.swing ?? 0, track?.swingDivision ?? 16);
    return {
        startTick: startTick + offset,
        endTick: startTick + duration + offset,
        offsetTicks: offset
    };
}
