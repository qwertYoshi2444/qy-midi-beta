import { STATE } from './state.js';
import { renderAll, startLerpAnimation } from './renderer.js';
import { audioCtx, initAudio, startScheduler, stopAllSounds, scheduleNotes, playReferenceAudio, stopReferenceAudio } from './audio-engine.js';

let animationId = null;
let playbackStartTime = 0;
let playbackStartTick = 0;
let playbackStartToken = 0;

const ICON_PLAY = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
const ICON_STOP = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h12v12H6z"/></svg>`;

function updatePlaybackButton(isPlaying) {
    const button = document.getElementById('btn-play');
    if (!button) return;
    button.classList.toggle('playing', isPlaying);
    button.innerHTML = isPlaying
        ? `${ICON_STOP} <span id="label-play">Stop</span>`
        : `${ICON_PLAY} <span id="label-play">Play</span>`;
}

export function startPlayback() {
    if (STATE.isPlaying) return true;
    const token = ++playbackStartToken;
    const audioReady = initAudio();
    if (!audioCtx || audioCtx.state === 'closed') return false;

    // Mark transport active immediately so recording and repeated transport input
    // keep their existing synchronous contract. On mobile, defer scheduling until
    // the AudioContext resume promise confirms that audio time can advance.
    STATE.isPlaying = true;
    updatePlaybackButton(true);
    playbackStartTime = audioCtx.currentTime;
    playbackStartTick = STATE.playheadTick;

    const activateTransport = () => {
        if (token !== playbackStartToken || !STATE.isPlaying || !audioCtx || audioCtx.state !== 'running') return;
        playbackStartTime = audioCtx.currentTime;
        playbackStartTick = STATE.playheadTick;
        startScheduler();
        playReferenceAudio(STATE.playheadTick);
        if (animationId !== null) cancelAnimationFrame(animationId);
        animationId = requestAnimationFrame(playbackLoop);
    };

    if (audioCtx.state === 'running') {
        activateTransport();
    } else {
        Promise.resolve(audioReady).then(isRunning => {
            if (token !== playbackStartToken || !STATE.isPlaying) return;
            if (isRunning && audioCtx?.state === 'running') activateTransport();
            else stopPlayback(true);
        }).catch(error => {
            console.warn('Playback could not resume the audio context.', error);
            if (token === playbackStartToken) stopPlayback(true);
        });
    }
    return true;
}

export function togglePlayback() {
    // Keyboard recording owns transport until REC is pressed again.
    if (STATE.isRecording || STATE.isCountingIn) return;
    if (STATE.isPlaying) stopPlayback();
    else startPlayback();

    const canvasGrid = document.getElementById('grid-canvas');
    if (canvasGrid) canvasGrid.focus();
}

export function getCurrentPlaybackTick() {
    if (!STATE.isPlaying || !audioCtx) return STATE.playheadTick;
    const rate = STATE.playbackRate || 1;
    const ticksPerSecond = (STATE.bpm * STATE.ppq / 60) * rate;
    return playbackStartTick + (audioCtx.currentTime - playbackStartTime) * ticksPerSecond;
}

export function syncPlaybackTime() {
    if (audioCtx && STATE.isPlaying) {
        playbackStartTime = audioCtx.currentTime;
        playbackStartTick = STATE.playheadTick;
    }
}

export function rewindToStart() {
    if (STATE.isRecording) return;
    STATE.playheadTick = 0;

    if (STATE.isPlaying) {
        playbackStartTick = 0;
        if (audioCtx) playbackStartTime = audioCtx.currentTime;
        stopAllSounds();
        stopReferenceAudio();
        startScheduler();
        playReferenceAudio(STATE.playheadTick);
    }

    STATE.targetScrollTick = 0;
    startLerpAnimation();
    renderAll();
}

function playbackLoop() {
    if (!STATE.isPlaying || !audioCtx) return;

    const rate = STATE.playbackRate || 1;
    const ticksPerSecond = (STATE.bpm * STATE.ppq / 60) * rate;
    const secondsPerTick = 60 / (STATE.bpm * STATE.ppq * rate);
    let nextTick = getCurrentPlaybackTick();

    if (STATE.loopActive && nextTick >= STATE.loopEnd) {
        const overrun = nextTick - STATE.loopEnd;
        STATE.playheadTick = STATE.loopStart + overrun;
        playbackStartTick = STATE.playheadTick;
        playbackStartTime = audioCtx.currentTime;
        stopAllSounds();
        stopReferenceAudio();
        startScheduler();
        playReferenceAudio(STATE.playheadTick);
    } else {
        STATE.playheadTick = nextTick;
    }

    scheduleNotes(STATE.playheadTick, 0.1, secondsPerTick);

    if (STATE.autoScroll) {
        const canvasGrid = document.getElementById('grid-canvas');
        if (canvasGrid) {
            const visibleTicks = canvasGrid.width / Math.max(0.01, STATE.targetZoomX);
            const scrollThresholdOffset = visibleTicks * 0.8;
            const scrollThresholdTick = STATE.targetScrollTick + scrollThresholdOffset;
            if (STATE.playheadTick > scrollThresholdTick) {
                STATE.targetScrollTick = STATE.playheadTick - scrollThresholdOffset;
                startLerpAnimation();
            }
            if (STATE.playheadTick < STATE.targetScrollTick) {
                STATE.targetScrollTick = Math.max(0, STATE.playheadTick);
                startLerpAnimation();
            }
        }
    }

    renderAll();
    animationId = requestAnimationFrame(playbackLoop);
}

export function stopPlayback(force = false) {
    if (!STATE.isPlaying) return false;
    if (STATE.isRecording && !force) return false;

    playbackStartToken++;
    STATE.playheadTick = getCurrentPlaybackTick();
    STATE.isPlaying = false;
    updatePlaybackButton(false);

    if (animationId !== null) {
        cancelAnimationFrame(animationId);
        animationId = null;
    }

    stopAllSounds();
    stopReferenceAudio();
    renderAll();
    return true;
}
