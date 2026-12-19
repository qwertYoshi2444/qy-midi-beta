import { STATE, syncPitchBendViewState, getTrackMidiChannel } from './state.js';
import { DRUM_KIT } from './drum-synth.js';
import { tickToX, xToTick, pitchToY, isBlackKey, getNoteName, getSelectionBoundingBox, getResizeHandleWidth } from './utils.js';
import { getActiveNotes } from './audio-engine.js'; 
import { offscreenCanvas, hasSpectrogramData, ANALYZER_CONFIG } from './audio-analyzer.js';
import { initControllerRenderer, renderControllerLane } from './controller-renderer.js';

let ctxGrid, ctxKeyboard, ctxTimeline;
let canvasGrid, canvasKeyboard, canvasTimeline;
let animationFrameId = null;
let animationFrameIdLerp = null;

export function initRenderer(gridCvs, keyCvs, timeCvs, controllerCvs = null, controllerRangeCvs = null, controllerRulerCvs = null) {
    canvasGrid = gridCvs;
    canvasKeyboard = keyCvs; 
    canvasTimeline = timeCvs;
    ctxGrid = canvasGrid.getContext('2d');
    if (canvasKeyboard) ctxKeyboard = canvasKeyboard.getContext('2d');
    ctxTimeline = canvasTimeline.getContext('2d');
    initControllerRenderer(controllerCvs, controllerRangeCvs, controllerRulerCvs);
}

export function renderAll() {
    if (!ctxGrid || !ctxTimeline) return;

    renderGrid();
    renderSpectrogram();
    renderGhostNotes();
    renderNotes();
    renderRecordingPreviewNotes();
    renderDyingNotes();
    
    if (STATE.selectionBox.active) {
        renderSelectionRect();
    } else {
        renderBoundingBox();
    }
    
    renderPlayheadGrid();

    const activeNotes = getActiveNotes();
    syncPlayingTrackIndicators(activeNotes);
    if (canvasKeyboard) renderKeyboard(activeNotes);
    renderTimeline();
    renderControllerLane();
}

export function startFadeOutAnimation() {
    if (!animationFrameId) animateFadeOut();
}

function animateFadeOut() {
    let stillAnimating = false;
    STATE.dyingNotes.forEach(note => {
        note.opacity -= 0.05;
        if (note.opacity > 0) stillAnimating = true;
    });
    STATE.dyingNotes = STATE.dyingNotes.filter(note => note.opacity > 0);
    renderAll();
    if (stillAnimating) {
        animationFrameId = requestAnimationFrame(animateFadeOut);
    } else {
        animationFrameId = null;
    }
}

export function startLerpAnimation() {
    if (!animationFrameIdLerp) animateLerp();
}

function animateLerp() {
    let needsUpdate = false;
    const lerpFactor = 0.2;
    const pitchViewTrack = syncPitchBendViewState();
    if (pitchViewTrack) {
        const rangeDelta = STATE.targetPitchBendViewRange - STATE.pitchBendViewRange;
        if (Math.abs(rangeDelta) > 0.0005) {
            STATE.pitchBendViewRange += rangeDelta * lerpFactor;
            needsUpdate = true;
        } else {
            STATE.pitchBendViewRange = STATE.targetPitchBendViewRange;
        }
        const centerDelta = STATE.targetPitchBendViewCenter - STATE.pitchBendViewCenter;
        if (Math.abs(centerDelta) > 0.001) {
            STATE.pitchBendViewCenter += centerDelta * lerpFactor;
            needsUpdate = true;
        } else {
            STATE.pitchBendViewCenter = STATE.targetPitchBendViewCenter;
        }
    } 

    if (Math.abs(STATE.targetZoomX - STATE.zoomX) > 0.001) {
        STATE.zoomX += (STATE.targetZoomX - STATE.zoomX) * lerpFactor;
        needsUpdate = true;
    } else {
        STATE.zoomX = STATE.targetZoomX;
    }

    if (Math.abs(STATE.targetZoomY - STATE.zoomY) > 0.01) {
        STATE.zoomY += (STATE.targetZoomY - STATE.zoomY) * lerpFactor;
        needsUpdate = true;
    } else {
        STATE.zoomY = STATE.targetZoomY;
    }

    if (Math.abs(STATE.targetScrollTick - STATE.scrollTick) > 0.1) {
        STATE.scrollTick += (STATE.targetScrollTick - STATE.scrollTick) * lerpFactor;
        needsUpdate = true;
    } else {
        STATE.scrollTick = STATE.targetScrollTick;
    }

    if (Math.abs(STATE.targetScrollPitch - STATE.scrollPitch) > 0.01) {
        STATE.scrollPitch += (STATE.targetScrollPitch - STATE.scrollPitch) * lerpFactor;
        needsUpdate = true;
    } else {
        STATE.scrollPitch = STATE.targetScrollPitch;
    }

    if (needsUpdate) {
        renderAll();
        animationFrameIdLerp = requestAnimationFrame(animateLerp);
    } else {
        animationFrameIdLerp = null;
    }
}

function renderGrid() {
    const w = canvasGrid.width, h = canvasGrid.height;
    ctxGrid.clearRect(0, 0, w, h);
    const topPitch = STATE.scrollPitch + 1;
    const bottomPitch = STATE.scrollPitch - (h / STATE.zoomY) - 1;

    for (let pitch = Math.floor(topPitch); pitch >= Math.floor(bottomPitch); pitch--) {
        if (pitch < 0 || pitch > 127) continue;
        const y = pitchToY(pitch);
        ctxGrid.fillStyle = isBlackKey(pitch) ? '#1a1c1d' : '#222527';
        ctxGrid.fillRect(0, y, w, STATE.zoomY);
        
        ctxGrid.strokeStyle = '#111'; 
        ctxGrid.lineWidth = 1;
        ctxGrid.beginPath(); 
        ctxGrid.moveTo(0, y + STATE.zoomY); 
        ctxGrid.lineTo(w, y + STATE.zoomY); 
        ctxGrid.stroke();
    }

    const snapTickVal = STATE.ppq / 4; 
    let currentTick = Math.floor(STATE.scrollTick / snapTickVal) * snapTickVal;
    
    while (currentTick <= xToTick(w)) {
        const x = tickToX(currentTick);
        if (x >= 0 && x <= w) { 
            ctxGrid.beginPath();
            if (currentTick % (STATE.ppq * 4) === 0) {
                ctxGrid.strokeStyle = '#666';
                ctxGrid.lineWidth = 2;
            } else if (currentTick % STATE.ppq === 0) {
                ctxGrid.strokeStyle = '#3a3a3a';
                ctxGrid.lineWidth = 1;
            } else {
                ctxGrid.strokeStyle = '#2a2a2a';
                ctxGrid.lineWidth = 1;
            }
            ctxGrid.moveTo(x, 0); 
            ctxGrid.lineTo(x, h); 
            ctxGrid.stroke();
        }
        currentTick += snapTickVal;
    }
}

function renderSpectrogram() {
    if (!STATE.showSpectrogram || !hasSpectrogramData()) return;

    const w = canvasGrid.width;
    const h = canvasGrid.height;
    
    // 現在画面に表示されているTick範囲
    const startTick = STATE.scrollTick;
    const endTick = xToTick(w);
    
    // BPMに基づく絶対時間の秒数（再生速度rateには依存させない）
    const secondsPerTick = 60 / (STATE.bpm * STATE.ppq);
    const startSec = startTick * secondsPerTick;
    const endSec = endTick * secondsPerTick;
    
    // オフスクリーンキャンバス(X軸)上でのピクセル位置
    const blocksPerSec = ANALYZER_CONFIG.BLOCK_PER_SEC;
    const sourceStartX = Math.max(0, startSec * blocksPerSec);
    const sourceEndX = Math.min(offscreenCanvas.width, endSec * blocksPerSec);
    const sourceWidth = sourceEndX - sourceStartX;
    
    if (sourceWidth <= 0 || sourceStartX >= offscreenCanvas.width) return;

    // Y軸（ピッチ）のマッピング
    const topPitch = STATE.scrollPitch;
    const bottomPitch = STATE.scrollPitch - (h / STATE.zoomY);
    
    const sourceMaxNote = ANALYZER_CONFIG.MAX_NOTE;
    const ppn = ANALYZER_CONFIG.PIXELS_PER_NOTE;
    
    const sourceTopY = (sourceMaxNote - topPitch) * ppn;
    const sourceBottomY = (sourceMaxNote - bottomPitch) * ppn;
    
    const sourceY = sourceTopY;
    const sourceHeight = sourceBottomY - sourceTopY;
    
    // 描画先のX座標と幅の計算
    const destStartX = tickToX(startTick);
    const destWidth = (sourceWidth / blocksPerSec) / secondsPerTick * STATE.zoomX;
    
    ctxGrid.save();
    // 設定された透明度（Opacity 0.0〜1.0）を適用
    const opacity = (STATE.analyzerParams && STATE.analyzerParams.opacity !== undefined) ? STATE.analyzerParams.opacity : 0.8;
    ctxGrid.globalAlpha = opacity;
    
    try {
        ctxGrid.drawImage(
            offscreenCanvas,
            sourceStartX, sourceY, sourceWidth, sourceHeight,
            destStartX, 0, destWidth, h
        );
    } catch (e) {
        // 描画エラーのフェイルセーフ
    }
    
    ctxGrid.restore();
}

function renderGhostNotes() {
    const heightPadding = 2;
    STATE.tracks.filter(t => t.id !== STATE.activeTrackId).forEach(track => {
        if (track.linkedTo !== null) return;
        
        track.notes.forEach(note => {
            const x = tickToX(note.tick);
            const y = pitchToY(note.pitch);
            const w = note.duration * STATE.zoomX;
            const h = STATE.zoomY;
            if (x + w < 0 || x > canvasGrid.width || y + h < 0 || y > canvasGrid.height) return;

            ctxGrid.fillStyle = note.muted ? 'rgba(85, 85, 85, 0.3)' : 'rgba(150, 150, 150, 0.4)';
            ctxGrid.strokeStyle = 'rgba(50, 50, 50, 0.5)';
            ctxGrid.lineWidth = 1;
            
            ctxGrid.beginPath();
            ctxGrid.rect(x, y + heightPadding, w, h - heightPadding * 2);
            ctxGrid.fill(); 
            ctxGrid.stroke();
        });
    });
}

function renderNotes() {
    const heightPadding = 2;
    const activeTrack = STATE.tracks.find(t => t.id === STATE.activeTrackId);
    if (!activeTrack) return;
    
    const isLinked = activeTrack.linkedTo !== null;
    
    STATE.notes.forEach(note => {
        const x = tickToX(note.tick);
        const y = pitchToY(note.pitch);
        const w = note.duration * STATE.zoomX;
        const h = STATE.zoomY;
        if (x + w < 0 || x > canvasGrid.width || y + h < 0 || y > canvasGrid.height) return;

        let fillColor = activeTrack.color;
        let strokeColor = activeTrack.borderColor;
        let lineWidth = 1;
        
        if (isLinked) {
            fillColor = note.muted ? '#666666' : '#999999';
            strokeColor = '#555555';
        } else {
            if (note.muted) {
                fillColor = '#555555'; strokeColor = '#333333';
            } else if (note.selected) {
                strokeColor = '#ffffff';
                lineWidth = 2;
            }
        }

        ctxGrid.fillStyle = fillColor; 
        ctxGrid.strokeStyle = strokeColor; 
        ctxGrid.lineWidth = lineWidth;
        
        ctxGrid.beginPath();
        ctxGrid.rect(x, y + heightPadding, w, h - heightPadding * 2);
        ctxGrid.fill(); 

        if (!isLinked && !note.muted && note.selected) {
            const handleWidth = getResizeHandleWidth(note.duration, STATE.zoomX);
            if (handleWidth > 0) {
                ctxGrid.save(); 
                ctxGrid.clip(); 
                ctxGrid.fillStyle = 'rgba(255, 255, 255, 0.8)';
                ctxGrid.fillRect(x + w - handleWidth, y + heightPadding, handleWidth, h - heightPadding * 2);
                ctxGrid.restore(); 
            }
        }

        ctxGrid.stroke();
        
        ctxGrid.fillStyle = note.muted ? 'rgba(255, 255, 255, 0.1)' : 'rgba(255, 255, 255, 0.3)'; 
        ctxGrid.fillRect(x + 2, y + heightPadding + 1, w - 4, 2);
        ctxGrid.fillStyle = note.muted ? 'rgba(0, 0, 0, 0.5)' : 'rgba(0, 0, 0, 0.3)'; 
        ctxGrid.fillRect(x + 2, y + heightPadding + (h/2) - 1, w - 4, 2);

        if (isLinked && w > 10) {
            ctxGrid.strokeStyle = 'rgba(0, 0, 0, 0.3)';
            ctxGrid.lineWidth = 1;
            ctxGrid.beginPath();
            ctxGrid.moveTo(x + 3, y + h - heightPadding - 2);
            ctxGrid.lineTo(x + w - 3, y + heightPadding + 2);
            ctxGrid.stroke();
        }

        if (w > 25 && h > 10 && !note.muted) {
            ctxGrid.fillStyle = isLinked ? 'rgba(0, 0, 0, 0.6)' : 'rgba(255, 255, 255, 0.8)';
            const fontSize = Math.min(11, h - 4); 
            ctxGrid.font = `${fontSize}px sans-serif`;
            ctxGrid.fillText(getNoteName(note.pitch), x + 4, y + (h / 2) + (fontSize / 3));
        }
    });
}

function renderRecordingPreviewNotes() {
    if (!Array.isArray(STATE.recordingPreviewNotes) || !STATE.recordingPreviewNotes.length) return;
    STATE.recordingPreviewNotes.forEach(preview => {
        const track = STATE.tracks.find(item => item.id === preview.trackId);
        if (!track) return;
        const tick = Math.max(0, Number(preview.startTick) || 0);
        const duration = Math.max(1, (Number(STATE.playheadTick) || tick) - tick);
        const x = tickToX(tick);
        const y = pitchToY(preview.pitch);
        const w = Math.max(2, duration * STATE.zoomX);
        const h = STATE.zoomY;
        if (x + w < 0 || x > canvasGrid.width || y + h < 0 || y > canvasGrid.height) return;

        ctxGrid.save();
        ctxGrid.globalAlpha = 0.72;
        ctxGrid.fillStyle = track.color;
        ctxGrid.strokeStyle = '#ffffff';
        ctxGrid.lineWidth = 1.5;
        ctxGrid.setLineDash([4, 3]);
        ctxGrid.fillRect(x, y + 2, w, Math.max(1, h - 4));
        ctxGrid.strokeRect(x + 0.5, y + 2.5, Math.max(1, w - 1), Math.max(1, h - 5));
        ctxGrid.restore();
    });
}

function renderDyingNotes() {
    const heightPadding = 2;
    STATE.dyingNotes.forEach(note => {
        const x = tickToX(note.tick);
        const y = pitchToY(note.pitch);
        const w = note.duration * STATE.zoomX;
        const h = STATE.zoomY;
        if (x + w < 0 || x > canvasGrid.width || y + h < 0 || y > canvasGrid.height) return;

        ctxGrid.globalAlpha = note.opacity;
        ctxGrid.strokeStyle = note.color;
        ctxGrid.lineWidth = 2; 
        
        ctxGrid.beginPath();
        ctxGrid.rect(x, y + heightPadding, w, h - heightPadding * 2);
        ctxGrid.stroke();
        ctxGrid.globalAlpha = 1.0; 
    });
}

function renderSelectionRect() {
    if (!STATE.selectionBox.active) return;
    const box = STATE.selectionBox;
    const minX = Math.min(box.startX, box.currentX);
    const minY = Math.min(box.startY, box.currentY);
    const w = Math.abs(box.currentX - box.startX);
    const h = Math.abs(box.currentY - box.startY);

    ctxGrid.fillStyle = 'rgba(255, 255, 255, 0.1)'; 
    ctxGrid.fillRect(minX, minY, w, h);
    ctxGrid.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctxGrid.lineWidth = 1;
    ctxGrid.strokeRect(minX, minY, w, h);
}

function renderBoundingBox() {
    const bbox = getSelectionBoundingBox();
    if (!bbox) return;

    const x = tickToX(bbox.minTick);
    const y = pitchToY(bbox.maxPitch);
    const w = (bbox.maxTick - bbox.minTick) * STATE.zoomX;
    const h = (bbox.maxPitch - bbox.minPitch + 1) * STATE.zoomY;

    if (x + w < 0 || x > canvasGrid.width || y + h < 0 || y > canvasGrid.height) return;

    ctxGrid.strokeStyle = 'rgba(255, 150, 50, 0.8)';
    ctxGrid.lineWidth = 1;
    ctxGrid.setLineDash([4, 4]); 
    ctxGrid.strokeRect(x, y, w, h);
    ctxGrid.setLineDash([]); 
}

function renderPlayheadGrid() {
    const x = tickToX(STATE.playheadTick);
    if (x >= -5 && x <= canvasGrid.width + 5) {
        ctxGrid.beginPath();
        ctxGrid.strokeStyle = 'rgba(50,184,77,0.18)';
        ctxGrid.lineWidth = 6.0;
        ctxGrid.moveTo(x, 0);
        ctxGrid.lineTo(x, canvasGrid.height);
        ctxGrid.stroke();

        ctxGrid.beginPath();
        ctxGrid.strokeStyle = '#32b84d';
        ctxGrid.lineWidth = 2.0;
        ctxGrid.moveTo(x, 0);
        ctxGrid.lineTo(x, canvasGrid.height);
        ctxGrid.stroke();
    }
}

function syncPlayingTrackIndicators(activeNotes) {
    const now = activeNotes.length && Number.isFinite(activeNotes[0].audioTime) ? activeNotes[0].audioTime : 0;
    const trackOnsets = new Map();
    activeNotes.forEach(note => {
        if (note.trackId === undefined || note.trackId === null) return;
        const key = String(note.trackId);
        const onset = Number.isFinite(note.startTime) ? note.startTime : now;
        trackOnsets.set(key, Math.max(trackOnsets.get(key) ?? -Infinity, onset));
    });
    document.querySelectorAll('.track-item[data-track-id]').forEach(item => {
        const onset = trackOnsets.get(String(item.dataset.trackId));
        const isPlaying = onset !== undefined;
        item.classList.toggle('is-playing', isPlaying);
        if (isPlaying) {
            // A short, steep decay begins at each note onset, rather than a steady glow for the full note.
            const elapsed = Math.max(0, now - onset);
            const opacity = Math.pow(Math.max(0, 1 - elapsed / 0.42), 3.2);
            item.style.setProperty('--track-glow-opacity', opacity.toFixed(3));
        } else {
            item.style.removeProperty('--track-glow-opacity');
        }
    });
}

function renderKeyboard(activeNotes = []) {
    const w = canvasKeyboard.width, h = canvasKeyboard.height;
    ctxKeyboard.clearRect(0, 0, w, h);
    const topPitch = STATE.scrollPitch + 1;
    const bottomPitch = STATE.scrollPitch - (h / STATE.zoomY) - 1;
    const playingPitches = {};
    activeNotes.forEach(note => {
        playingPitches[note.pitch] = note.color;
    });
    const activeTrack = STATE.tracks.find(track => track.id === STATE.activeTrackId);
    const drumMode = activeTrack && getTrackMidiChannel(activeTrack) === 9;

    for (let pitch = Math.floor(topPitch); pitch >= Math.floor(bottomPitch); pitch--) {
        if (pitch < 0 || pitch > 127) continue;
        const y = pitchToY(pitch);
        
        ctxKeyboard.fillStyle = drumMode ? ((pitch >= 35 && pitch <= 81) ? '#27383d' : '#20282b') : (isBlackKey(pitch) ? '#1e1e1e' : '#e0e0e0');
        ctxKeyboard.fillRect(0, y, w, STATE.zoomY);

        if (playingPitches[pitch]) {
            ctxKeyboard.fillStyle = playingPitches[pitch];
            ctxKeyboard.globalAlpha = 0.5;
            ctxKeyboard.fillRect(0, y, w, STATE.zoomY);
            ctxKeyboard.globalAlpha = 1.0;
        }
        
        ctxKeyboard.strokeStyle = '#000'; 
        ctxKeyboard.strokeRect(0, y, w, STATE.zoomY);
        
        if (drumMode) {
            const instrument = DRUM_KIT.instruments?.[String(pitch)];
            ctxKeyboard.fillStyle = instrument ? '#e7f0f2' : '#9aa5a8';
            ctxKeyboard.font = `${Math.max(8, Math.min(11, STATE.zoomY * 0.43))}px sans-serif`;
            const label = instrument ? instrument.shortName : String(pitch);
            if (STATE.zoomY >= 10) {
                ctxKeyboard.save();
                ctxKeyboard.textAlign = 'right';
                ctxKeyboard.fillText(label, w - 5, y + Math.max(9, STATE.zoomY * 0.68), Math.max(0, w - 10));
                ctxKeyboard.restore();
            }
        } else if (pitch % 12 === 0) {
            ctxKeyboard.fillStyle = '#333';
            ctxKeyboard.font = '10px sans-serif';
            ctxKeyboard.fillText(getNoteName(pitch), w - 25, y + STATE.zoomY - 5);
        }
    }
}

function renderTimeline() {
    const w = canvasTimeline.width, h = canvasTimeline.height;
    ctxTimeline.clearRect(0, 0, w, h);
    ctxTimeline.fillStyle = '#3b4043';
    ctxTimeline.fillRect(0, 0, w, h);

    const loopStartX = tickToX(STATE.loopStart);
    const loopEndX = tickToX(STATE.loopEnd);
    
    if (loopEndX >= 0 && loopStartX <= w) {
        if (STATE.loopActive) {
            ctxTimeline.fillStyle = 'rgba(51, 255, 51, 0.2)';
            ctxTimeline.fillRect(loopStartX, 0, loopEndX - loopStartX, h);
            ctxTimeline.fillStyle = '#33cc33';
            ctxTimeline.fillRect(loopStartX, 0, loopEndX - loopStartX, 3);
            ctxTimeline.fillStyle = '#33ff33';
            ctxTimeline.fillRect(loopStartX, 0, 4, h);
            ctxTimeline.fillRect(loopEndX - 4, 0, 4, h);
        } else {
            ctxTimeline.fillStyle = 'rgba(150, 150, 150, 0.15)';
            ctxTimeline.fillRect(loopStartX, 0, loopEndX - loopStartX, h);
            ctxTimeline.fillStyle = '#666';
            ctxTimeline.fillRect(loopStartX, 0, loopEndX - loopStartX, 3);
            ctxTimeline.fillStyle = '#888';
            ctxTimeline.fillRect(loopStartX, 0, 3, h);
            ctxTimeline.fillRect(loopEndX - 3, 0, 3, h);
        }
    }

    let currentTick = Math.floor(STATE.scrollTick / (STATE.ppq * 4)) * (STATE.ppq * 4);
    ctxTimeline.fillStyle = '#d0d0d0'; 
    ctxTimeline.font = '11px sans-serif';
    
    while (currentTick <= xToTick(w)) {
        const x = tickToX(currentTick);
        if (x >= 0 && x <= w) {
            ctxTimeline.fillText((currentTick / (STATE.ppq * 4)) + 1, x + 5, 20);
            ctxTimeline.beginPath(); 
            ctxTimeline.strokeStyle = '#666'; 
            ctxTimeline.moveTo(x, h - 5); 
            ctxTimeline.lineTo(x, h); 
            ctxTimeline.stroke();
        }
        currentTick += (STATE.ppq * 4);
    }

    const phX = tickToX(STATE.playheadTick);
    if (phX >= -10 && phX <= w + 10) {
        ctxTimeline.fillStyle = '#32b84d'; 
        ctxTimeline.beginPath();
        ctxTimeline.moveTo(phX - 6, 0);
        ctxTimeline.lineTo(phX + 6, 0);
        ctxTimeline.lineTo(phX, 12);
        ctxTimeline.fill();
        
        ctxTimeline.beginPath();
        ctxTimeline.strokeStyle = '#32b84d';
        ctxTimeline.lineWidth = 2.0;
        ctxTimeline.moveTo(phX, 12);
        ctxTimeline.lineTo(phX, h);
        ctxTimeline.stroke();
    }
}
if (typeof window !== 'undefined') {
    window.addEventListener('qym:drum-kit-loaded', () => {
        if (canvasKeyboard) renderKeyboard(getActiveNotes());
    });
}
