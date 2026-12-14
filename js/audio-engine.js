import { STATE, getTrackMidiChannel, getChannelAutomationEvents, getAutomationValueAtTick, getPitchBendValueAtTick, getChannelPitchBendRange } from './state.js';

export let audioCtx = null;
let masterGain = null; 
let limiterNode = null; 

let previewSource = null;
let previewGain = null;
let currentPreviewPitch = -1;

const scheduledNoteIds = new Set(); 
let activeNodes =[]; 
let scheduledNodes = [];
let previewState = { pitch: -1, color: null, trackId: null, isPlaying: false };

// HTMLMediaElement によるネイティブ・タイムストレッチ再生ノード
let refAudioElement = null;
let refMediaSource = null;
let refGain = null;
let refObjectUrl = null;

let pulse25Wave = null;
let pulse12Wave = null;
let noiseBuffer = null;

export function initAudio() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        
        masterGain = audioCtx.createGain();
        
        limiterNode = audioCtx.createDynamicsCompressor();
        limiterNode.threshold.value = -3.0; 
        limiterNode.knee.value = 0.0;       
        limiterNode.ratio.value = 20.0;     
        limiterNode.attack.value = 0.005;   
        limiterNode.release.value = 0.050;  

        masterGain.connect(limiterNode);
        limiterNode.connect(audioCtx.destination);
        
        updateMasterVolume();

        pulse25Wave = createPulseWave(0.25);
        pulse12Wave = createPulseWave(0.125);
        noiseBuffer = createNoiseBuffer();
    }
    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }
}

function createPulseWave(duty) {
    const terms = 30; 
    const real = new Float32Array(terms + 1);
    const imag = new Float32Array(terms + 1);
    
    real[0] = duty;
    for (let i = 1; i <= terms; i++) {
        real[i] = (2 / (i * Math.PI)) * Math.sin(i * Math.PI * duty);
        imag[i] = 0; 
    }
    return audioCtx.createPeriodicWave(real, imag, { disableNormalization: false });
}

function createNoiseBuffer() {
    if (!audioCtx) return null;
    const bufferSize = audioCtx.sampleRate * 2; 
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const output = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
        output[i] = Math.random() * 2 - 1; 
    }
    return buffer;
}

export function updateMasterVolume() {
    if (masterGain && audioCtx) {
        masterGain.gain.setTargetAtTime(STATE.masterVolume, audioCtx.currentTime, 0.01);
    }
}

function pitchToFreq(pitch) {
    return 440 * Math.pow(2, (pitch - 69) / 12);
}

export function isTrackAudible(track) {
    if (!track) return false;
    if (track.isMuted) return false;
    
    const isAnyInstSoloed = STATE.tracks.some(t => t.isSoloed);
    const isRefSoloed = STATE.referenceTrack.isSoloed;
    
    if (isAnyInstSoloed || isRefSoloed) {
        return track.isSoloed;
    }
    return true;
}

export function stopTrackSounds(trackId) {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    
    activeNodes = activeNodes.filter(nodeObj => {
        if (nodeObj.trackId === trackId) {
            try {
                nodeObj.gain.gain.cancelScheduledValues(t);
                nodeObj.gain.gain.setValueAtTime(nodeObj.gain.gain.value, t);
                nodeObj.gain.gain.linearRampToValueAtTime(0, t + 0.02); 
                nodeObj.source.stop(t + 0.02);
            } catch (e) {}
            return false;
        }
        return true;
    });
    
    scheduledNodes = scheduledNodes.filter(n => n.trackId !== trackId);
    
    const prefix = `${trackId}_`;
    for (const compoundId of scheduledNoteIds) {
        if (compoundId.startsWith(prefix)) {
            scheduledNoteIds.delete(compoundId);
        }
    }
}

export function evaluateMuteSolo() {
    STATE.tracks.forEach(track => {
        if (!isTrackAudible(track)) {
            stopTrackSounds(track.id);
        }
    });
}

export async function loadReferenceAudio(file) {
    initAudio();

    // 1. スペクトログラム解析用の AudioBuffer をデコード
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    STATE.referenceTrack.buffer = audioBuffer;
    STATE.referenceTrack.sourceFile = file;
    STATE.referenceTrack.sourceFileType = file.type || 'application/octet-stream';
    STATE.referenceTrack.fileName = file.name;
    STATE.referenceTrack.isLoaded = true;

    // 2. タイムストレッチ再生用の HTMLAudioElement を準備
    if (refObjectUrl) {
        URL.revokeObjectURL(refObjectUrl);
    }
    refObjectUrl = URL.createObjectURL(file);

    if (!refAudioElement) {
        refAudioElement = new Audio();
        refAudioElement.preservesPitch = true;

        refMediaSource = audioCtx.createMediaElementSource(refAudioElement);
        refGain = audioCtx.createGain();
        refMediaSource.connect(refGain);
        refGain.connect(masterGain);
    }

    refAudioElement.src = refObjectUrl;
    refAudioElement.load();
    updateReferenceVolume();
}

export function playReferenceAudio(startTick) {
    if (!audioCtx || !STATE.referenceTrack.isLoaded || !refAudioElement) return;
    
    stopReferenceAudio();

    // ピッチを維持した再生速度の設定
    refAudioElement.playbackRate = STATE.playbackRate || 1.0;
    refAudioElement.preservesPitch = true;

    const secondsPerTick = 60 / (STATE.bpm * STATE.ppq);
    const offsetSeconds = startTick * secondsPerTick;

    if (offsetSeconds < refAudioElement.duration || isNaN(refAudioElement.duration)) {
        refAudioElement.currentTime = offsetSeconds;
        refAudioElement.play().catch(e => {
            // 自動再生制限等による一時的なエラーをハンドリング
            console.warn("Reference audio play interrupted:", e);
        });
    }
}

export function updateReferencePlaybackParams() {
    if (refAudioElement) {
        refAudioElement.playbackRate = STATE.playbackRate || 1.0;
        refAudioElement.preservesPitch = true;
    }
}

export function stopReferenceAudio() {
    if (refAudioElement) {
        refAudioElement.pause();
    }
}

export function updateReferenceVolume() {
    if (!refGain || !audioCtx) return;
    
    const isMuted = STATE.referenceTrack.isMuted;
    const isAnyInstSoloed = STATE.tracks.some(t => t.isSoloed);
    const isRefSoloed = STATE.referenceTrack.isSoloed;

    let audible = true;
    if (isMuted) audible = false;
    if (isAnyInstSoloed && !isRefSoloed) audible = false;

    const targetVol = audible ? STATE.referenceTrack.volume : 0;
    refGain.gain.setTargetAtTime(targetVol, audioCtx.currentTime, 0.01);
}

export function playPreview(pitch, trackId) {
    if (!audioCtx) return;
    const track = STATE.tracks.find(t => t.id === trackId);
    if (!isTrackAudible(track)) return;

    if (previewSource && currentPreviewPitch === pitch) return;
    stopPreview(true);

    currentPreviewPitch = pitch;
    previewState = { pitch, color: track.color, trackId: track.id, startTime: audioCtx.currentTime, isPlaying: true };
    
    const trackTranspose = track.transpose || 0;
    const actualPitch = Math.max(0, Math.min(127, pitch + STATE.globalTranspose + trackTranspose));
    
    previewGain = audioCtx.createGain();

    if (track.waveform === 'noise' && noiseBuffer) {
        previewSource = audioCtx.createBufferSource();
        previewSource.buffer = noiseBuffer;
        previewSource.loop = true;
        previewSource.playbackRate.value = Math.pow(2, (actualPitch - 60) / 12);
    } else {
        previewSource = audioCtx.createOscillator();
        if (track.waveform === 'pulse25' && pulse25Wave) {
            previewSource.setPeriodicWave(pulse25Wave);
        } else if (track.waveform === 'pulse12' && pulse12Wave) {
            previewSource.setPeriodicWave(pulse12Wave);
        } else {
            previewSource.type = track.waveform;
        }
        previewSource.frequency.value = pitchToFreq(actualPitch);
    }

    const t = audioCtx.currentTime;
    const trackVol = track.volume !== undefined ? track.volume : 1.0;
    const maxVolume = 0.3 * trackVol;

    previewGain.gain.setValueAtTime(0, t);
    previewGain.gain.linearRampToValueAtTime(maxVolume, t + track.attack);
    const sustainLevel = maxVolume * track.sustain;
    previewGain.gain.setTargetAtTime(sustainLevel, t + track.attack, track.decay);

    previewSource.connect(previewGain);
    previewGain.connect(masterGain);
    previewSource.start();
}

export function stopPreview(immediate = false) {
    previewState.isPlaying = false;
    
    if (!previewSource || !previewGain || !audioCtx) return;

    const t = audioCtx.currentTime;
    previewGain.gain.cancelScheduledValues(t);
    previewGain.gain.setValueAtTime(previewGain.gain.value, t);

    if (immediate) {
        previewGain.gain.linearRampToValueAtTime(0, t + 0.01);
        previewSource.stop(t + 0.01);
    } else {
        const track = STATE.tracks.find(t => t.id === STATE.activeTrackId);
        const releaseTime = track ? track.release : 0.1;
        previewGain.gain.exponentialRampToValueAtTime(0.0001, t + releaseTime);
        previewSource.stop(t + releaseTime);
    }

    previewSource = null;
    previewGain = null;
    currentPreviewPitch = -1;
}

export function startScheduler() {
    scheduledNoteIds.clear();
    scheduledNodes = [];
    stopAllSounds();
}

export function stopAllSounds() {
    if (!audioCtx) return;
    const t = audioCtx.currentTime;
    
    activeNodes.forEach(node => {
        try {
            node.gain.gain.cancelScheduledValues(t);
            node.gain.gain.setValueAtTime(node.gain.gain.value, t);
            node.gain.gain.linearRampToValueAtTime(0, t + 0.02); 
            node.source.stop(t + 0.02);
        } catch (e) {}
    });
    
    activeNodes =[];
    scheduledNoteIds.clear();
    scheduledNodes = [];
}

export function scheduleNotes(currentTick, lookaheadTime, secondsPerTick) {
    if (!audioCtx) return;
    
    const lookaheadTicks = lookaheadTime / secondsPerTick;
    const endTick = currentTick + lookaheadTicks;
    
    STATE.tracks.forEach(track => {
        if (!isTrackAudible(track)) return;
        
        let notesToPlay = track.notes;
        if (track.linkedTo !== null) {
            const srcTrack = STATE.tracks.find(t => t.id === track.linkedTo);
            if (srcTrack) notesToPlay = srcTrack.notes;
        }
        
        notesToPlay.forEach(note => {
            const compoundId = `${track.id}_${note.id}`;
            const noteEndTick = note.tick + note.duration;
            
            if (noteEndTick > currentTick && note.tick < endTick && !note.muted && !scheduledNoteIds.has(compoundId)) {
                let startTimeOffset = (note.tick - currentTick) * secondsPerTick;
                let actualStartTime = audioCtx.currentTime + startTimeOffset;
                
                let offsetIntoNote = 0;
                
                if (actualStartTime < audioCtx.currentTime) {
                    offsetIntoNote = audioCtx.currentTime - actualStartTime;
                    actualStartTime = audioCtx.currentTime; 
                }
                
                const totalDurationTime = note.duration * secondsPerTick;
                const remainingDurationTime = totalDurationTime - offsetIntoNote;
                
                if (remainingDurationTime > 0) {
                    const effectiveTick = note.tick + (offsetIntoNote / secondsPerTick);
                    scheduleSingleNote(note, track, actualStartTime, remainingDurationTime, offsetIntoNote, compoundId, effectiveTick);
                    scheduledNoteIds.add(compoundId);
                }
            }
        });
    });
}

function scheduleSingleNote(note, track, startTime, durationTime, offsetIntoNote, compoundId, effectiveTick) {
    let sourceNode;
    const gain = audioCtx.createGain();
    const panner = audioCtx.createStereoPanner();

    const trackTranspose = track.transpose || 0;
    const actualPitch = Math.max(0, Math.min(127, note.pitch + STATE.globalTranspose + trackTranspose));
    const isNoise = track.waveform === 'noise' && noiseBuffer;

    if (isNoise) {
        sourceNode = audioCtx.createBufferSource();
        sourceNode.buffer = noiseBuffer;
        sourceNode.loop = true;
        sourceNode.playbackRate.value = Math.pow(2, (actualPitch - 60) / 12);
    } else {
        sourceNode = audioCtx.createOscillator();
        if (track.waveform === 'pulse25' && pulse25Wave) {
            sourceNode.setPeriodicWave(pulse25Wave);
        } else if (track.waveform === 'pulse12' && pulse12Wave) {
            sourceNode.setPeriodicWave(pulse12Wave);
        } else {
            sourceNode.type = track.waveform;
        }
        sourceNode.frequency.value = pitchToFreq(actualPitch);
    }

    const velocity = Math.max(1, Math.min(127, Number(note.velocity ?? 100))) / 127;
    const trackVol = track.volume !== undefined ? track.volume : 1.0;
    const maxVolume = 0.3 * trackVol * velocity;
    const sustainLevel = maxVolume * Math.max(0.01, track.sustain);

    const rate = STATE.playbackRate || 1.0;
    const scaledAttack = track.attack / rate;
    const scaledDecay = track.decay / rate;
    const scaledRelease = track.release / rate;

    if (offsetIntoNote === 0) {
        gain.gain.setValueAtTime(0, startTime);
        gain.gain.linearRampToValueAtTime(maxVolume, startTime + scaledAttack);
        gain.gain.setTargetAtTime(sustainLevel, startTime + scaledAttack, scaledDecay);
    } else {
        let currentVol = 0;
        if (offsetIntoNote < scaledAttack && scaledAttack > 0) {
            currentVol = maxVolume * (offsetIntoNote / scaledAttack);
            gain.gain.setValueAtTime(currentVol, startTime);
            gain.gain.linearRampToValueAtTime(maxVolume, startTime + (scaledAttack - offsetIntoNote));
            gain.gain.setTargetAtTime(sustainLevel, startTime + (scaledAttack - offsetIntoNote), scaledDecay);
        } else {
            const timeSinceDecayStart = offsetIntoNote - scaledAttack;
            currentVol = sustainLevel + (maxVolume - sustainLevel) * Math.exp(-timeSinceDecayStart / Math.max(0.001, scaledDecay));
            gain.gain.setValueAtTime(currentVol, startTime);
            gain.gain.setTargetAtTime(sustainLevel, startTime, Math.max(0.001, scaledDecay));
        }
    }

    const releaseStartTime = startTime + durationTime;
    gain.gain.setValueAtTime(sustainLevel, releaseStartTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, releaseStartTime + scaledRelease);

    const channel = getTrackMidiChannel(track);
    const bendRange = getChannelPitchBendRange(channel);
    const secondsPerTick = 60 / (STATE.bpm * STATE.ppq * (STATE.playbackRate || 1));
    const panEvents = getChannelAutomationEvents(channel, 'pan');
    const bendEvents = getChannelAutomationEvents(channel, 'pitchBend');
    const initialPan = getAutomationValueAtTick(channel, 'pan', effectiveTick);
    const initialBend = getPitchBendValueAtTick(channel, effectiveTick);
    const panMidi = Math.max(0, Math.min(127, initialPan));
    const panValue = panMidi <= 64 ? (panMidi - 64) / 64 : (panMidi - 64) / 63;
    panner.pan.setValueAtTime(panValue, startTime);

    const applyBend = (value, time, ramp = false) => {
        const normalized = (Math.max(0, Math.min(16383, value)) - 8192) / 8192;
        const semitones = normalized * bendRange;
        if (isNoise) {
            const rate = Math.pow(2, (actualPitch - 60 + semitones) / 12);
            if (ramp) sourceNode.playbackRate.linearRampToValueAtTime(rate, time);
            else sourceNode.playbackRate.setValueAtTime(rate, time);
        } else if (sourceNode.detune) {
            if (ramp) sourceNode.detune.linearRampToValueAtTime(semitones * 100, time);
            else sourceNode.detune.setValueAtTime(semitones * 100, time);
        }
    };
    applyBend(initialBend, startTime);

    const noteEndTick = note.tick + note.duration;
    panEvents.forEach(event => {
        if (event.tick <= effectiveTick || event.tick > noteEndTick) return;
        const time = startTime + (event.tick - effectiveTick) * secondsPerTick;
        const panMidi = Math.max(0, Math.min(127, event.value));
        panner.pan.setValueAtTime(panMidi <= 64 ? (panMidi - 64) / 64 : (panMidi - 64) / 63, time);
    });
    bendEvents.forEach(event => {
        if (event.tick <= effectiveTick || event.tick > noteEndTick) return;
        const time = startTime + (event.tick - effectiveTick) * secondsPerTick;
        applyBend(event.value, time, event.interpolation !== 'step');
    });

    sourceNode.connect(gain);
    gain.connect(panner);
    panner.connect(masterGain);

    if (isNoise) sourceNode.start(startTime, offsetIntoNote);
    else sourceNode.start(startTime);
    sourceNode.stop(releaseStartTime + scaledRelease);

    const nodeObj = {
        source: sourceNode,
        gain,
        panner,
        trackId: track.id,
        pitchBend: {
            param: isNoise ? sourceNode.playbackRate : sourceNode.detune,
            isNoise,
            actualPitch,
            channel,
            effectiveTick,
            noteEndTick,
            startTime,
            secondsPerTick
        }
    };
    activeNodes.push(nodeObj);

    const nodeInfo = {
        pitch: note.pitch,
        color: track.color,
        startTime: startTime,
        endTime: releaseStartTime + scaledRelease,
        trackId: track.id,
        compoundId: compoundId
    };
    scheduledNodes.push(nodeInfo);

    sourceNode.onended = () => {
        activeNodes = activeNodes.filter(n => n !== nodeObj);
        scheduledNodes = scheduledNodes.filter(n => n !== nodeInfo);
        try { gain.disconnect(); panner.disconnect(); sourceNode.disconnect(); } catch (e) {}
    };
}

function bendValueToParameter(value, bendRange, actualPitch, isNoise) {
    const normalized = (Math.max(0, Math.min(16383, value)) - 8192) / 8192;
    const semitones = normalized * bendRange;
    return isNoise
        ? Math.pow(2, (actualPitch - 60 + semitones) / 12)
        : semitones * 100;
}

/** Rebuild only the future Pitch Bend automation on notes already scheduled.
 * This is used when a bend point or the channel bend range is edited during playback.
 */
export function refreshActivePitchBends() {
    if (!audioCtx || !activeNodes.length) return;
    const now = audioCtx.currentTime;

    activeNodes.forEach(nodeObj => {
        const bend = nodeObj.pitchBend;
        const param = bend?.param;
        if (!bend || !param) return;

        const isFutureNote = bend.startTime > now;
        const currentTick = isFutureNote
            ? bend.effectiveTick
            : Math.min(bend.noteEndTick, bend.effectiveTick + (now - bend.startTime) / bend.secondsPerTick);
        const scheduleStartTime = isFutureNote ? bend.startTime : now;
        const bendRange = getChannelPitchBendRange(bend.channel);
        const currentValue = getPitchBendValueAtTick(bend.channel, currentTick);

        try {
            param.cancelScheduledValues(now);
            param.setValueAtTime(
                bendValueToParameter(currentValue, bendRange, bend.actualPitch, bend.isNoise),
                scheduleStartTime
            );

            getChannelAutomationEvents(bend.channel, 'pitchBend').forEach(event => {
                if (event.tick <= currentTick || event.tick > bend.noteEndTick) return;
                const eventTime = bend.startTime + (event.tick - bend.effectiveTick) * bend.secondsPerTick;
                if (eventTime <= now) return;
                const targetValue = bendValueToParameter(event.value, bendRange, bend.actualPitch, bend.isNoise);
                if (event.interpolation === 'step') param.setValueAtTime(targetValue, eventTime);
                else param.linearRampToValueAtTime(targetValue, eventTime);
            });
        } catch (error) {
            // An audio source that has already ended may reject automation updates.
        }
    });
}

export function getActiveNotes() {
    if (!audioCtx) return [];
    const t = audioCtx.currentTime;
    const active = [];

    scheduledNodes.forEach(node => {
        if (t >= node.startTime && t <= node.endTime) {
            active.push({ pitch: node.pitch, color: node.color, trackId: node.trackId, startTime: node.startTime, audioTime: t });
        }
    });

    if (previewState.isPlaying && previewState.pitch !== -1) {
        active.push({ pitch: previewState.pitch, color: previewState.color, trackId: previewState.trackId, startTime: previewState.startTime ?? t, audioTime: t });
    }

    return active;
}
