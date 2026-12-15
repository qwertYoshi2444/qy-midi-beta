import { STATE, getTrackMidiChannel, getChannelAutomationEvents, getChannelPitchBendRange } from './state.js';
import { getSwingNoteTiming } from './timing.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, Math.round(Number(value) || 0)));

function toVLQ(value) {
    let buffer = [value & 0x7F];
    while ((value >>= 7) > 0) buffer.unshift((value & 0x7F) | 0x80);
    return buffer;
}

function stringToBytes(str) {
    return Array.from(String(str || '')).map(c => c.charCodeAt(0) & 0x7F);
}

function to16Bit(value) {
    return [(value >> 8) & 0xFF, value & 0xFF];
}

function to32Bit(value) {
    return [(value >> 24) & 0xFF, (value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF];
}

function appendMetaText(events, text) {
    const bytes = stringToBytes(text);
    events.push({ type: 'raw', tick: 0, priority: -3, bytes: [0x00, 0xFF, 0x03, ...toVLQ(bytes.length), ...bytes] });
}

/** Convert interpolation segments to discrete MIDI Pitch Bend messages.
 * Linear segments emit one point per PPQ tick; Step segments emit only their
 * destination point. Source project events are never modified.
 */
function expandPitchBendEvents(events) {
    const expanded = [];
    let previousTick = 0;
    let previousValue = 8192;

    [...events].sort((a, b) => a.tick - b.tick).forEach(event => {
        const targetTick = Math.max(0, Math.round(Number(event.tick) || 0));
        const targetValue = clamp(event.value, 0, 16383);
        if (event.interpolation !== 'linear') {
            expanded.push({ tick: targetTick, value: targetValue, trackId: event.trackId });
        } else if (targetTick <= previousTick) {
            expanded.push({ tick: targetTick, value: targetValue, trackId: event.trackId });
        } else {
            const span = targetTick - previousTick;
            for (let tick = previousTick + 1; tick <= targetTick; tick++) {
                const progress = (tick - previousTick) / span;
                expanded.push({
                    tick,
                    value: clamp(previousValue + (targetValue - previousValue) * progress, 0, 16383),
                    trackId: event.trackId
                });
            }
        }
        previousTick = targetTick;
        previousValue = targetValue;
    });

    return expanded;
}

/** Export the editor state as a Standard MIDI File (format 1). */
export function exportToMIDI() {
    const hasContent = STATE.tracks.some(track => {
        const notes = track.linkedTo !== null
            ? (STATE.tracks.find(t => t.id === track.linkedTo)?.notes || [])
            : track.notes;
        return notes.some(n => !n.muted) || (track.panEvents || []).length || (track.pitchBendEvents || []).length;
    });
    if (!hasContent) {
        alert('ノートまたはコントローラーイベントがありません。');
        return;
    }

    const trackChunks = [];
    const conductorData = [
        0x00,
        0xFF, 0x51, 0x03,
        ...[
            (Math.round(60000000 / STATE.bpm) >> 16) & 0xFF,
            (Math.round(60000000 / STATE.bpm) >> 8) & 0xFF,
            Math.round(60000000 / STATE.bpm) & 0xFF
        ],
        0x00, 0xFF, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08,
        0x00, 0xFF, 0x2F, 0x00
    ];
    trackChunks.push(conductorData);

    const channelsWithContent = new Set();
    STATE.tracks.forEach(track => {
        const source = track.linkedTo !== null ? STATE.tracks.find(t => t.id === track.linkedTo) : null;
        const notes = source ? source.notes : track.notes;
        if (notes.some(n => !n.muted) || (track.panEvents || []).length || (track.pitchBendEvents || []).length) {
            channelsWithContent.add(getTrackMidiChannel(track));
        }
    });

    const mergedPan = new Map();
    const expandedBend = new Map();
    for (const channel of channelsWithContent) {
        mergedPan.set(channel, getChannelAutomationEvents(channel, 'pan'));
        // Expand from the complete channel-wide sequence so a linear segment
        // remains continuous even when its two endpoints belong to different tracks.
        expandedBend.set(channel, expandPitchBendEvents(getChannelAutomationEvents(channel, 'pitchBend')));
    }

    const setupWritten = new Set();
    STATE.tracks.forEach((track, trackIndex) => {
        let trackNotes = track.notes;
        if (track.linkedTo !== null) {
            const source = STATE.tracks.find(t => t.id === track.linkedTo);
            if (source) trackNotes = source.notes;
        }
        const channel = getTrackMidiChannel(track);
        const activeNotes = trackNotes.filter(n => !n.muted);
        const panEvents = (mergedPan.get(channel) || []).filter(e => e.trackId === track.id);
        const bendEvents = (expandedBend.get(channel) || []).filter(e => e.trackId === track.id);
        const needsSetup = channelsWithContent.has(channel) && !setupWritten.has(channel);
        if (!activeNotes.length && !panEvents.length && !bendEvents.length && !needsSetup) return;

        const events = [];
        if (needsSetup) {
            setupWritten.add(channel);
            const bendRange = getChannelPitchBendRange(channel);
            const range = clamp(Math.floor(bendRange), 0, 127);
            const cents = clamp(Math.round((bendRange - range) * 100), 0, 99);
            // RPN 0,0: Pitch Bend Sensitivity. Default range is ±2 semitones.
            events.push(
                { type: 'cc', tick: 0, controller: 101, value: 0, priority: 0 },
                { type: 'cc', tick: 0, controller: 100, value: 0, priority: 0 },
                { type: 'cc', tick: 0, controller: 6, value: range, priority: 0 },
                { type: 'cc', tick: 0, controller: 38, value: cents, priority: 0 },
                { type: 'cc', tick: 0, controller: 101, value: 127, priority: 0 },
                { type: 'cc', tick: 0, controller: 100, value: 127, priority: 0 }
            );
        }

        appendMetaText(events, track.name);

        const trackTranspose = track.transpose || 0;
        activeNotes.forEach(note => {
            const pitch = clamp(note.pitch + STATE.globalTranspose + trackTranspose, 0, 127);
            const velocity = clamp(note.velocity ?? 100, 1, 127);
            const timing = getSwingNoteTiming(note, track, STATE.ppq);
            events.push({ type: 'on', tick: Math.max(0, Math.round(timing.startTick)), pitch, velocity, priority: 2 });
            events.push({ type: 'off', tick: Math.max(0, Math.round(timing.endTick)), pitch, velocity: 0, priority: 1 });
        });
        panEvents.forEach(event => events.push({
            type: 'cc', tick: Math.max(0, event.tick), controller: 10,
            value: clamp(event.value, 0, 127), priority: 0
        }));
        bendEvents.forEach(event => {
            events.push({ type: 'bend', tick: event.tick, value: event.value, priority: 0 });
        });

        events.sort((a, b) => a.tick - b.tick || (a.priority ?? 0) - (b.priority ?? 0));
        const trackData = [];
        let currentTick = 0;
        events.forEach(event => {
            if (event.type === 'raw') {
                // Meta name events are emitted at tick zero before timed events.
                trackData.push(...event.bytes);
                return;
            }
            const delta = Math.max(0, event.tick - currentTick);
            currentTick = Math.max(currentTick, event.tick);
            trackData.push(...toVLQ(delta));
            if (event.type === 'on') {
                trackData.push(0x90 + channel, event.pitch, event.velocity);
            } else if (event.type === 'off') {
                trackData.push(0x80 + channel, event.pitch, 0);
            } else if (event.type === 'cc') {
                trackData.push(0xB0 + channel, event.controller, event.value);
            } else if (event.type === 'bend') {
                trackData.push(0xE0 + channel, event.value & 0x7F, (event.value >> 7) & 0x7F);
            }
        });
        trackData.push(0x00, 0xFF, 0x2F, 0x00);
        trackChunks.push(trackData);
    });

    const midiBytes = [
        0x4D, 0x54, 0x68, 0x64,
        0x00, 0x00, 0x00, 0x06,
        0x00, 0x01,
        ...to16Bit(trackChunks.length),
        ...to16Bit(STATE.ppq)
    ];
    trackChunks.forEach(data => midiBytes.push(0x4D, 0x54, 0x72, 0x6B, ...to32Bit(data.length), ...data));

    const blob = new Blob([new Uint8Array(midiBytes)], { type: 'audio/midi' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `export_${STATE.bpm}bpm.mid`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Parse MIDI notes, CC10 pan and 14-bit pitch-bend per source MIDI channel. */
export function parseMIDI(arrayBuffer) {
    const data = new DataView(arrayBuffer);
    let offset = 0;
    const ensure = count => {
        if (offset + count > data.byteLength) throw new Error('MIDIファイルが途中で終わっています。');
    };
    const readString = len => {
        ensure(len);
        let str = '';
        for (let i = 0; i < len; i++) str += String.fromCharCode(data.getUint8(offset++));
        return str;
    };
    const read32 = () => { ensure(4); const v = data.getUint32(offset); offset += 4; return v; };
    const read16 = () => { ensure(2); const v = data.getUint16(offset); offset += 2; return v; };
    const read8 = () => { ensure(1); return data.getUint8(offset++); };
    const readVLQ = () => {
        let value = 0;
        for (let i = 0; i < 4; i++) {
            const byte = read8();
            value = (value << 7) | (byte & 0x7F);
            if (!(byte & 0x80)) return value;
        }
        throw new Error('不正なMIDI可変長数値です。');
    };

    if (readString(4) !== 'MThd') throw new Error('Invalid MIDI file (MThd not found)');
    const headerLength = read32();
    const format = read16();
    const trackCount = read16();
    const division = read16();
    if (headerLength > 6) offset += headerLength - 6;
    if (division & 0x8000) throw new Error('SMPTEタイムベースのMIDIには対応していません。');
    const originalPPQ = division || 96;
    const scale = 96 / originalPPQ;

    let resultBpm = 120;
    const rawTracks = [];
    for (let sourceTrackIndex = 0; sourceTrackIndex < trackCount; sourceTrackIndex++) {
        if (offset >= data.byteLength) break;
        const chunkType = readString(4);
        const chunkLength = read32();
        const chunkEnd = offset + chunkLength;
        if (chunkEnd > data.byteLength) throw new Error('MIDIトラックの長さが不正です。');
        if (chunkType !== 'MTrk') { offset = chunkEnd; continue; }

        let tick = 0;
        let runningStatus = 0;
        let trackName = '';
        const channels = new Map();
        const activeNotes = new Map();
        const getChannel = channel => {
            if (!channels.has(channel)) channels.set(channel, {
                channel, notes: [], panEvents: [], pitchBendEvents: [], pitchBendRange: 2, pitchBendRangeSet: false,
                rpnMSB: 127, rpnLSB: 127, bendRangeSemitones: 2, bendRangeCents: 0
            });
            return channels.get(channel);
        };

        while (offset < chunkEnd) {
            const delta = readVLQ();
            tick += delta;
            let status = read8();
            if (status < 0x80) {
                if (!runningStatus) throw new Error('MIDI running statusが不正です。');
                offset--;
                status = runningStatus;
            } else if (status < 0xF0) {
                runningStatus = status;
            } else if (status === 0xFF) {
                runningStatus = 0;
                const metaType = read8();
                const length = readVLQ();
                if (metaType === 0x2F) { offset += length; break; }
                if (metaType === 0x51 && length === 3) {
                    const microseconds = (read8() << 16) | (read8() << 8) | read8();
                    if (microseconds > 0) resultBpm = Math.round(60000000 / microseconds * 1000) / 1000;
                } else if (metaType === 0x03) {
                    trackName = readString(length);
                } else {
                    offset += length;
                }
                continue;
            } else if (status === 0xF0 || status === 0xF7) {
                runningStatus = 0;
                offset += readVLQ();
                continue;
            } else {
                runningStatus = 0;
                // System common/realtime events are not retained.
                const lengths = { 0xF1: 1, 0xF2: 2, 0xF3: 1, 0xF6: 0, 0xF8: 0, 0xFA: 0, 0xFB: 0, 0xFC: 0, 0xFE: 0 };
                offset += lengths[status] ?? 0;
                continue;
            }

            const eventType = status >> 4;
            const channel = status & 0x0F;
            if (eventType === 0x8 || eventType === 0x9) {
                const pitch = read8();
                const velocity = read8();
                const key = `${channel}:${pitch}`;
                const ch = getChannel(channel);
                if (eventType === 0x9 && velocity > 0) {
                    if (!activeNotes.has(key)) activeNotes.set(key, []);
                    activeNotes.get(key).push({ pitch, tick, velocity });
                } else {
                    const queue = activeNotes.get(key);
                    if (queue?.length) {
                        const start = queue.shift();
                        ch.notes.push({
                            pitch: start.pitch,
                            tick: Math.round(start.tick * scale),
                            duration: Math.max(1, Math.round((tick - start.tick) * scale)),
                            velocity: clamp(start.velocity, 1, 127), muted: false, selected: false
                        });
                        if (!queue.length) activeNotes.delete(key);
                    }
                }
            } else if (eventType === 0xB) {
                const controller = read8();
                const value = read8();
                const ch = getChannel(channel);
                if (controller === 10) {
                    ch.panEvents.push({ tick: Math.round(tick * scale), value: clamp(value, 0, 127) });
                } else if (controller === 101) {
                    ch.rpnMSB = value;
                } else if (controller === 100) {
                    ch.rpnLSB = value;
                } else if (controller === 6 && ch.rpnMSB === 0 && ch.rpnLSB === 0) {
                    ch.bendRangeSemitones = clamp(value, 0, 127);
                    ch.pitchBendRange = ch.bendRangeSemitones + ch.bendRangeCents / 100;
                    ch.pitchBendRangeSet = true;
                } else if (controller === 38 && ch.rpnMSB === 0 && ch.rpnLSB === 0) {
                    ch.bendRangeCents = clamp(value, 0, 99);
                    ch.pitchBendRange = ch.bendRangeSemitones + ch.bendRangeCents / 100;
                    ch.pitchBendRangeSet = true;
                }
            } else if (eventType === 0xE) {
                const lsb = read8();
                const msb = read8();
                getChannel(channel).pitchBendEvents.push({
                    tick: Math.round(tick * scale), value: (msb << 7) | lsb, interpolation: 'step'
                });
            } else if (eventType === 0xA) {
                read8(); read8();
            } else if (eventType === 0xC || eventType === 0xD) {
                read8();
            } else {
                throw new Error(`未対応のMIDIイベントです: 0x${status.toString(16)}`);
            }
        }
        offset = chunkEnd;

        if (!channels.size && trackName) getChannel(0);
        const entries = Array.from(channels.values());
        entries.forEach(ch => {
            const channelLabel = entries.length > 1 ? ` (CH${ch.channel + 1})` : '';
            const drum = ch.channel === 9;
            rawTracks.push({
                rawName: `${trackName || `MIDI Track ${sourceTrackIndex + 1}`}${drum ? ' (Drums)' : channelLabel}`,
                notes: ch.notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch),
                panEvents: ch.panEvents,
                pitchBendEvents: ch.pitchBendEvents,
                pitchBendRange: ch.pitchBendRange ?? 2,
                pitchBendRangeSet: ch.pitchBendRangeSet,
                sourceMidiChannel: ch.channel,
                trackType: drum ? 'drum' : 'melodic',
                idIndex: rawTracks.length + 1
            });
        });
    }

    // In MIDI 1.0, controller streams belong to the channel, not to an
    // individual track. If the same source channel is spread over several
    // SMF tracks, consolidate its automation and copy it to each note-bearing
    // editor track. This preserves the sound after this editor reassigns
    // melodic channels according to its visible track order.
    const channelAutomation = new Map();
    rawTracks.forEach(track => {
        const channel = track.sourceMidiChannel;
        if (!channelAutomation.has(channel)) {
            channelAutomation.set(channel, {
                pan: new Map(), bend: new Map(), bendRange: 2,
                bendRangeSet: false, hasNotes: false
            });
        }
        const shared = channelAutomation.get(channel);
        track.panEvents.forEach(event => shared.pan.set(event.tick, { ...event }));
        track.pitchBendEvents.forEach(event => shared.bend.set(event.tick, { ...event }));
        if (track.pitchBendRangeSet) {
            shared.bendRange = track.pitchBendRange;
            shared.bendRangeSet = true;
        }
        if (track.notes.length) shared.hasNotes = true;
    });

    const normalizedRawTracks = [];
    const keptControllerOnlyChannels = new Set();
    rawTracks.forEach(track => {
        const shared = channelAutomation.get(track.sourceMidiChannel);
        if (shared.hasNotes) {
            // Controller-only source tracks are folded into note tracks above.
            if (!track.notes.length) return;
            track.panEvents = Array.from(shared.pan.values()).sort((a, b) => a.tick - b.tick);
            track.pitchBendEvents = Array.from(shared.bend.values()).sort((a, b) => a.tick - b.tick);
            if (shared.bendRangeSet) track.pitchBendRange = shared.bendRange;
        } else {
            // Keep one editor track for a channel containing automation only.
            if (keptControllerOnlyChannels.has(track.sourceMidiChannel)) return;
            keptControllerOnlyChannels.add(track.sourceMidiChannel);
            track.panEvents = Array.from(shared.pan.values()).sort((a, b) => a.tick - b.tick);
            track.pitchBendEvents = Array.from(shared.bend.values()).sort((a, b) => a.tick - b.tick);
            if (shared.bendRangeSet) track.pitchBendRange = shared.bendRange;
        }
        normalizedRawTracks.push(track);
    });

    const processedTracks = [];
    const linkRegex = /^\[L:(\d+),T:([+-]?\d+)\]\s*(.*)$/;
    normalizedRawTracks.forEach(rt => {
        let finalName = rt.rawName;
        let linkedToId = null;
        let transposeVal = 0;
        let notesToKeep = rt.notes;
        let linkStatus = 'standard';
        const match = rt.rawName.match(linkRegex);
        if (match) {
            const targetSrcId = parseInt(match[1], 10);
            const tVal = parseInt(match[2], 10);
            const cleanName = match[3];
            const sourceTrack = processedTracks.find(pt => pt.originalId === targetSrcId);
            if (sourceTrack) {
                const srcNotes = sourceTrack.notes;
                const loadedNotes = rt.notes;
                let isMatch = srcNotes.length === loadedNotes.length;
                if (isMatch) {
                    for (const srcNote of srcNotes) {
                        const loaded = loadedNotes.find(n => Math.abs(n.tick - srcNote.tick) < 2 && n.pitch - tVal === srcNote.pitch);
                        if (!loaded || Math.abs(loaded.duration - srcNote.duration) > 2) { isMatch = false; break; }
                    }
                }
                linkedToId = targetSrcId;
                transposeVal = tVal;
                finalName = cleanName;
                if (!isMatch) {
                    linkStatus = 'mismatch';
                    notesToKeep = rt.notes;
                } else {
                    linkStatus = 'linked';
                    notesToKeep = [];
                }
            } else {
                finalName = cleanName;
            }
        }
        processedTracks.push({ ...rt, name: finalName, notes: notesToKeep, linkedToId, transpose: transposeVal, originalId: rt.idIndex, linkStatus });
    });

    const finalTracks = processedTracks.map(track => ({
        name: track.name,
        notes: track.notes,
        _linkedToOriginalId: track.linkedToId,
        _transpose: track.transpose,
        _linkStatus: track.linkStatus,
        _panEvents: track.panEvents,
        _pitchBendEvents: track.pitchBendEvents,
        _pitchBendRange: track.pitchBendRange,
        _sourceMidiChannel: track.sourceMidiChannel,
        _trackType: track.trackType
    }));
    return { bpm: resultBpm, tracks: finalTracks, format };
}
