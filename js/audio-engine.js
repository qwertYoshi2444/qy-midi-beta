import { STATE, getTrackMidiChannel, getChannelAutomationEvents, getAutomationValueAtTick, getPitchBendValueAtTick, getChannelPitchBendRange } from './state.js';
import { getSwingNoteTiming } from './timing.js';
import { getPreferences } from './preferences.js';
import { initDrumSynth, playDrumNote, stopDrumVoice } from './drum-synth.js';

export let audioCtx = null;
let masterGain = null; 
let limiterNode = null;
let metronomeGain = null;
let metronomeLimiterNode = null; 

let previewSource = null;
let previewGain = null;
let currentPreviewPitch = -1;

const scheduledNoteIds = new Set();
const scheduledMetronomeTicks = new Set();
const metronomeNodes = new Set();
const transportMetronomeNodes = new Set();
let activeNodes =[]; 
let scheduledNodes = [];
let previewState = { pitch: -1, color: null, trackId: null, isPlaying: false };
const keyboardVoices = new Map();
const activeDrumVoices = new Map();
let drumVoiceSequence = 0;

// HTMLMediaElement によるネイティブ・タイムストレッチ再生ノード
let refAudioElement = null;
let refMediaSource = null;
let refGain = null;
let refObjectUrl = null;

let pulse25Wave = null;
let pulse12Wave = null;
let noiseBuffer = null;

let audioResumePromise = null;

export function initAudio() {
    if (!audioCtx) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return Promise.resolve(false);
        audioCtx = new AudioContextClass();

        masterGain = audioCtx.createGain();

        limiterNode = audioCtx.createDynamicsCompressor();
        limiterNode.threshold.value = -3.0;
        limiterNode.knee.value = 0.0;
        limiterNode.ratio.value = 20.0;
        limiterNode.attack.value = 0.005;
        limiterNode.release.value = 0.050;

        masterGain.connect(limiterNode);
        limiterNode.connect(audioCtx.destination);

        // Keep click level completely independent from the instrument/master fader.
        // A dedicated limiter prevents boosted clicks from clipping without allowing
        // loud synth voices to modulate the metronome through a shared compressor.
        metronomeGain = audioCtx.createGain();
        metronomeLimiterNode = audioCtx.createDynamicsCompressor();
        metronomeLimiterNode.threshold.value = -3.0;
        metronomeLimiterNode.knee.value = 0.0;
        metronomeLimiterNode.ratio.value = 20.0;
        metronomeLimiterNode.attack.value = 0.003;
        metronomeLimiterNode.release.value = 0.045;
        metronomeGain.connect(metronomeLimiterNode);
        metronomeLimiterNode.connect(audioCtx.destination);

        updateMasterVolume();
        updateMetronomeVolume();

        pulse25Wave = createPulseWave(0.25);
        pulse12Wave = createPulseWave(0.125);
        noiseBuffer = createNoiseBuffer();
        initDrumSynth(audioCtx, masterGain);
    }

    // Calling resume() synchronously from the first trusted pointer/key event is
    // important on mobile browsers. Return the promise so transport startup can
    // wait until the context is actually running without requiring another action.
    if (audioCtx.state !== 'running' && audioCtx.state !== 'closed') {
        if (!audioResumePromise) {
            audioResumePromise = audioCtx.resume()
                .then(() => audioCtx.state === 'running')
                .catch(error => {
                    console.warn('AudioContext could not be resumed.', error);
                    return false;
                })
                .finally(() => { audioResumePromise = null; });
        }
        return audioResumePromise;
    }
    return Promise.resolve(audioCtx.state === 'running');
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

export function updateMetronomeVolume() {
    if (!metronomeGain || !audioCtx) return;
    const raw = Number(getPreferences().metronomeVolume ?? 50);
    const normalized = Math.max(0, Math.min(100, Number.isFinite(raw) ? raw : 50));
    // 50% is the boosted reference level; 100% provides up to 2x that level.
    metronomeGain.gain.setTargetAtTime(normalized / 50, audioCtx.currentTime, 0.015);
}

function fadeAndStopMetronomeNodes(nodes) {
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    Array.from(nodes).forEach(node => {
        try {
            node.gain.gain.cancelScheduledValues(now);
            node.gain.gain.setValueAtTime(Math.max(0.0001, node.gain.gain.value), now);
            node.gain.gain.linearRampToValueAtTime(0.0001, now + 0.008);
            node.oscillator.stop(now + 0.01);
        } catch (error) {}
        nodes.delete(node);
        metronomeNodes.delete(node);
    });
}

/** Stop only transport clicks. Count-in clicks remain independent. */
export function syncMetronomePlaybackEnabled(enabled) {
    if (!enabled) {
        fadeAndStopMetronomeNodes(transportMetronomeNodes);
        scheduledMetronomeTicks.clear();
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
    for (const [keyCode, voice] of Array.from(keyboardVoices.entries())) {
        if (voice.trackId === trackId) stopKeyboardVoice(keyCode, true);
    }
    const t = audioCtx.currentTime;
    for (const [voiceId, voice] of Array.from(activeDrumVoices.entries())) {
        if (voice.trackId === trackId) { stopDrumVoice(voice.bus, 0.02); activeDrumVoices.delete(voiceId); }
    }
    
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
    // Also recover contexts that a mobile browser may have suspended again
    // after backgrounding or an idle period.
    initAudio();
    if (!audioCtx || audioCtx.state === 'closed') return;

    const track = STATE.tracks.find(t => t.id === trackId);
    if (!isTrackAudible(track)) {
        stopPreview(true);
        return;
    }

    if (previewSource && currentPreviewPitch === pitch && previewState.trackId === track.id) return;
    stopPreview(true);
    if (getTrackMidiChannel(track) === 9) {
        const bus = playDrumNote(pitch, 100, track.volume ?? 1);
        if (bus) {
            const voiceId = `preview-${++drumVoiceSequence}`;
            activeDrumVoices.set(voiceId, { trackId: track.id, bus });
            setTimeout(() => activeDrumVoices.delete(voiceId), 5100);
        }
        currentPreviewPitch = pitch;
        previewState = { pitch, color: track.color, trackId: track.id, isPlaying: false };
        return;
    }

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
    const attack = Math.max(0.001, Number(track.attack) || 0.001);
    const decay = Math.max(0.001, Number(track.decay) || 0.001);

    previewGain.gain.setValueAtTime(0, t);
    previewGain.gain.linearRampToValueAtTime(maxVolume, t + attack);
    const sustainLevel = maxVolume * track.sustain;
    previewGain.gain.setTargetAtTime(sustainLevel, t + attack, decay);

    previewSource.connect(previewGain);
    previewGain.connect(masterGain);
    previewSource.start();
}

export function stopPreview(immediate = false) {
    const source = previewSource;
    const gain = previewGain;
    const trackId = previewState.trackId;
    previewState.isPlaying = false;

    if (source && gain && audioCtx && audioCtx.state !== 'closed') {
        const now = audioCtx.currentTime;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);

        if (immediate) {
            gain.gain.linearRampToValueAtTime(0, now + 0.01);
            source.stop(now + 0.01);
        } else {
            // Use the voice's own track, not whichever track happens to be selected
            // when the pointer is released.
            const track = STATE.tracks.find(item => item.id === trackId);
            const releaseTime = Math.max(0.001, Math.min(3, Number(track?.release ?? 0.1) || 0.1));
            gain.gain.exponentialRampToValueAtTime(0.0001, now + releaseTime);
            source.stop(now + releaseTime);
        }
    }

    previewSource = null;
    previewGain = null;
    currentPreviewPitch = -1;
    previewState = { pitch: -1, color: null, trackId: null, isPlaying: false };
}

/** Start a polyphonic QWERTY keyboard audition voice, keyed by physical KeyboardEvent.code. */
export function startKeyboardVoice(keyCode, pitch, trackId, velocityValue = 100) {
    if (!keyCode || keyboardVoices.has(keyCode)) return false;
    initAudio();
    if (!audioCtx || !masterGain) return false;

    const track = STATE.tracks.find(item => item.id === trackId);
    if (!isTrackAudible(track)) return false;
    if (getTrackMidiChannel(track) === 9) {
        const bus = playDrumNote(pitch, velocityValue, track.volume ?? 1);
        if (!bus) return false;
        keyboardVoices.set(keyCode, { drum: true, bus, pitch, color: track.color, trackId, startTime: audioCtx.currentTime });
        const voice = keyboardVoices.get(keyCode);
        setTimeout(() => { if (keyboardVoices.get(keyCode) === voice) keyboardVoices.delete(keyCode); }, 5100);
        return true;
    }

    let sourceNode;
    const gain = audioCtx.createGain();
    const trackTranspose = track.transpose || 0;
    const actualPitch = Math.max(0, Math.min(127, pitch + STATE.globalTranspose + trackTranspose));
    const isNoise = track.waveform === 'noise' && noiseBuffer;

    if (isNoise) {
        sourceNode = audioCtx.createBufferSource();
        sourceNode.buffer = noiseBuffer;
        sourceNode.loop = true;
        sourceNode.playbackRate.value = Math.pow(2, (actualPitch - 60) / 12);
    } else {
        sourceNode = audioCtx.createOscillator();
        if (track.waveform === 'pulse25' && pulse25Wave) sourceNode.setPeriodicWave(pulse25Wave);
        else if (track.waveform === 'pulse12' && pulse12Wave) sourceNode.setPeriodicWave(pulse12Wave);
        else sourceNode.type = track.waveform || 'sawtooth';
        sourceNode.frequency.value = pitchToFreq(actualPitch);
    }

    const now = audioCtx.currentTime;
    const velocity = Math.max(1, Math.min(127, Number(velocityValue) || 100)) / 127;
    const trackVolume = Number(track.volume ?? 1);
    const peak = Math.max(0, 0.3 * trackVolume * velocity);
    const sustain = peak * Math.max(0.01, Number(track.sustain ?? 0.75));
    const attack = Math.max(0.0001, Number(track.attack ?? 0.0001));
    const decay = Math.max(0.001, Number(track.decay ?? 0.1));

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(peak, now + attack);
    gain.gain.setTargetAtTime(sustain, now + attack, decay);

    sourceNode.connect(gain);
    gain.connect(masterGain);
    sourceNode.start(now);

    const voice = {
        source: sourceNode,
        gain,
        pitch,
        color: track.color,
        trackId,
        startTime: now,
        release: Math.max(0.001, Number(track.release ?? 0.005)),
        isNoise
    };
    keyboardVoices.set(keyCode, voice);
    sourceNode.onended = () => {
        if (keyboardVoices.get(keyCode) === voice) keyboardVoices.delete(keyCode);
        try { gain.disconnect(); sourceNode.disconnect(); } catch (error) {}
    };
    return true;
}

/** Release one QWERTY voice using the active track's release envelope. */
export function stopKeyboardVoice(keyCode, immediate = false) {
    const voice = keyboardVoices.get(keyCode);
    if (!voice || !audioCtx) return;
    keyboardVoices.delete(keyCode);
    if (voice.drum) {
        if (immediate) stopDrumVoice(voice.bus, 0.015);
        return;
    }

    const now = audioCtx.currentTime;
    const endTime = now + (immediate ? 0.015 : voice.release);
    try {
        if (typeof voice.gain.gain.cancelAndHoldAtTime === 'function') {
            voice.gain.gain.cancelAndHoldAtTime(now);
        } else {
            const currentValue = Math.max(0.0001, Number(voice.gain.gain.value) || 0.0001);
            voice.gain.gain.cancelScheduledValues(now);
            voice.gain.gain.setValueAtTime(currentValue, now);
        }
        if (immediate) {
            voice.gain.gain.linearRampToValueAtTime(0, endTime);
        } else {
            voice.gain.gain.exponentialRampToValueAtTime(0.0001, endTime);
        }
        voice.source.stop(endTime + 0.005);
    } catch (error) {
        try { voice.source.stop(); } catch (stopError) {}
    }
}

export function stopAllKeyboardVoices(immediate = true) {
    for (const keyCode of Array.from(keyboardVoices.keys())) stopKeyboardVoice(keyCode, immediate);
}

function scheduleMetronomeClick(time, accented = false, ownerSet = metronomeNodes) {
    if (!audioCtx || !metronomeGain) return null;
    const oscillator = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(accented ? 1320 : 880, time);
    gain.gain.setValueAtTime(0.0001, time);
    // Roughly 3x the former peak amplitude at the default 50% setting.
    // Accent-to-normal balance and the original click envelope are preserved.
    gain.gain.exponentialRampToValueAtTime(accented ? 0.42 : 0.27, time + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    oscillator.connect(gain);
    gain.connect(metronomeGain);
    const node = { oscillator, gain, ownerSet };
    ownerSet.add(node);
    oscillator.onended = () => {
        ownerSet.delete(node);
        metronomeNodes.delete(node);
        try { gain.disconnect(); oscillator.disconnect(); } catch (error) {}
    };
    metronomeNodes.add(node);
    oscillator.start(time);
    oscillator.stop(time + 0.05);
    return node;
}

/** Schedule an independent four-beat count-in. The returned handle can cancel it. */
export function scheduleCountIn(bpm, beats = 4) {
    initAudio();
    if (!audioCtx) return null;
    const safeBpm = Math.max(10, Math.min(1000, Number(bpm) || 120));
    const beatSeconds = 60 / safeBpm;
    const count = Math.max(1, Math.min(16, Math.round(Number(beats) || 4)));
    const startTime = audioCtx.currentTime + 0.05;
    const ownedNodes = new Set();
    for (let beat = 0; beat < count; beat++) {
        scheduleMetronomeClick(startTime + beat * beatSeconds, beat === 0, ownedNodes);
    }
    let cancelled = false;
    return {
        startTime,
        endTime: startTime + count * beatSeconds,
        cancel() {
            if (cancelled) return;
            cancelled = true;
            const now = audioCtx?.currentTime ?? 0;
            ownedNodes.forEach(node => {
                try {
                    node.gain.gain.cancelScheduledValues(now);
                    node.gain.gain.setValueAtTime(Math.max(0.0001, node.gain.gain.value), now);
                    node.gain.gain.linearRampToValueAtTime(0.0001, now + 0.008);
                    node.oscillator.stop(now + 0.01);
                } catch (error) {}
            });
            ownedNodes.clear();
        }
    };
}

function scheduleMetronome(currentTick, endTick, secondsPerTick) {
    if (!audioCtx || !getPreferences().metronomeEnabled) return;
    const ppq = Math.max(1, Number(STATE.ppq) || 96);
    const barTicks = ppq * 4;
    let firstTick = Math.ceil((currentTick - 1e-6) / ppq) * ppq;
    const previousBeat = Math.floor(currentTick / ppq) * ppq;
    if ((currentTick - previousBeat) * secondsPerTick <= 0.035) firstTick = previousBeat;

    for (let tick = firstTick; tick <= endTick + 1e-6; tick += ppq) {
        const key = Math.round(tick);
        if (scheduledMetronomeTicks.has(key)) continue;
        scheduledMetronomeTicks.add(key);
        const time = Math.max(audioCtx.currentTime, audioCtx.currentTime + (tick - currentTick) * secondsPerTick);
        scheduleMetronomeClick(time, Math.round(tick) % barTicks === 0, transportMetronomeNodes);
    }
}

export function startScheduler() {
    scheduledNoteIds.clear();
    scheduledNodes = [];
    scheduledMetronomeTicks.clear();
    stopAllSounds();
}

export function stopAllSounds() {
    if (!audioCtx) return;
    // Live QWERTY audition voices are independent from transport playback.
    stopAllKeyboardVoices(true);
    for (const voice of activeDrumVoices.values()) stopDrumVoice(voice.bus, 0.02);
    activeDrumVoices.clear();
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
    metronomeNodes.forEach(node => {
        try {
            node.gain.gain.cancelScheduledValues(t);
            node.gain.gain.setValueAtTime(Math.max(0.0001, node.gain.gain.value), t);
            node.gain.gain.linearRampToValueAtTime(0.0001, t + 0.01);
            node.oscillator.stop(t + 0.012);
        } catch (error) {}
    });
    metronomeNodes.clear();
    transportMetronomeNodes.clear();
    scheduledMetronomeTicks.clear();
    scheduledNoteIds.clear();
    scheduledNodes = [];
}

export function scheduleNotes(currentTick, lookaheadTime, secondsPerTick) {
    if (!audioCtx) return;

    const lookaheadTicks = lookaheadTime / secondsPerTick;
    const endTick = currentTick + lookaheadTicks;
    if (STATE.isPlaying) scheduleMetronome(currentTick, endTick, secondsPerTick);

    STATE.tracks.forEach(track => {
        if (!isTrackAudible(track)) return;

        let notesToPlay = track.notes;
        if (track.linkedTo !== null) {
            const srcTrack = STATE.tracks.find(t => t.id === track.linkedTo);
            if (srcTrack) notesToPlay = srcTrack.notes;
        }

        notesToPlay.forEach(note => {
            const compoundId = `${track.id}_${note.id}`;
            if (getTrackMidiChannel(track) === 9) {
                const noteStartTick = note.tick;
                if (noteStartTick >= currentTick && noteStartTick < endTick && !note.muted && !scheduledNoteIds.has(compoundId)) {
                    const when = audioCtx.currentTime + Math.max(0, (noteStartTick - currentTick) * secondsPerTick);
                    const bus = playDrumNote(note.pitch, note.velocity ?? 100, track.volume ?? 1, when);
                    if (bus) {
                        const voiceId = `${track.id}_${note.id}`;
                        activeDrumVoices.set(voiceId, { trackId: track.id, bus });
                        setTimeout(() => activeDrumVoices.delete(voiceId), 5100);
                    }
                    scheduledNoteIds.add(compoundId);
                }
                return;
            }
            const swingTiming = getSwingNoteTiming(note, track, STATE.ppq);
            const noteStartTick = swingTiming.startTick;
            const noteEndTick = swingTiming.endTick;

            if (noteEndTick > currentTick && noteStartTick < endTick && !note.muted && !scheduledNoteIds.has(compoundId)) {
                const startTimeOffset = (noteStartTick - currentTick) * secondsPerTick;
                let actualStartTime = audioCtx.currentTime + startTimeOffset;
                let offsetIntoNote = 0;

                if (actualStartTime < audioCtx.currentTime) {
                    offsetIntoNote = audioCtx.currentTime - actualStartTime;
                    actualStartTime = audioCtx.currentTime;
                }

                const totalDurationTime = (noteEndTick - noteStartTick) * secondsPerTick;
                const remainingDurationTime = totalDurationTime - offsetIntoNote;

                if (remainingDurationTime > 0) {
                    const effectiveTick = noteStartTick + (offsetIntoNote / secondsPerTick);
                    scheduleSingleNote(
                        note, track, actualStartTime, remainingDurationTime,
                        offsetIntoNote, compoundId, effectiveTick, noteEndTick
                    );
                    scheduledNoteIds.add(compoundId);
                }
            }
        });
    });
}

function scheduleSingleNote(note, track, startTime, durationTime, offsetIntoNote, compoundId, effectiveTick, scheduledNoteEndTick) {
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

    const noteEndTick = scheduledNoteEndTick ?? (note.tick + note.duration);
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
    keyboardVoices.forEach(voice => {
        active.push({ pitch: voice.pitch, color: voice.color, trackId: voice.trackId, startTime: voice.startTime, audioTime: t });
    });

    return active;
}
