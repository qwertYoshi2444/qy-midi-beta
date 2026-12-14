import { STATE } from './state.js';

export const ANALYZER_CONFIG = {
    BLOCK_PER_SEC: 25,
    MIN_NOTE: 21,
    MAX_NOTE: 143,
    PIXELS_PER_NOTE: 4 // ピクセル密度(描画解像度)。軽量化のため4に設定
};

const NUM_NOTES = ANALYZER_CONFIG.MAX_NOTE - ANALYZER_CONFIG.MIN_NOTE + 1;

let worker = null;
let rawSpectrogramData = null;
let currentNumBlocks = 0;
let currentMaxEnergy = 0;

export const offscreenCanvas = document.createElement('canvas');
const offscreenCtx = offscreenCanvas.getContext('2d', { alpha: true });

function getWaveToneColor(value) {
    value = Math.max(0, Math.min(1, value));
    let r = 0, g = 0, b = 0;
    if (value < 0.2) { b = (value / 0.2) * 255; } 
    else if (value < 0.4) { b = 255; g = ((value - 0.2) / 0.2) * 255; } 
    else if (value < 0.6) { g = 255; b = 255 - ((value - 0.4) / 0.2) * 255; } 
    else if (value < 0.8) { g = 255; r = ((value - 0.6) / 0.2) * 255; } 
    else { r = 255; g = 255 - ((value - 0.8) / 0.2) * 255; }
    return [r, g, b, 255];
}

export function startAnalysis(audioBuffer, quality, onProgress, onComplete) {
    if (worker) {
        worker.terminate();
    }
    
    worker = new Worker('./js/audio-analyzer.worker.js');
    
    worker.onmessage = (e) => {
        if (e.data.type === 'progress') {
            if (onProgress) onProgress(e.data.progress);
        } else if (e.data.type === 'done') {
            rawSpectrogramData = e.data.spectrogramData;
            currentNumBlocks = e.data.numBlocks;
            currentMaxEnergy = e.data.globalMaxEnergy;
            
            updateOffscreenCanvas();
            
            if (onComplete) onComplete();
            
            worker.terminate();
            worker = null;
        }
    };

    const channelData = audioBuffer.getChannelData(0);
    
    // Float32ArrayをコピーしてWorkerに送る
    const dataCopy = new Float32Array(channelData);
    worker.postMessage({
        audioData: dataCopy,
        sampleRate: audioBuffer.sampleRate,
        quality: quality
    }, [dataCopy.buffer]);
}

export function updateOffscreenCanvas() {
    if (!rawSpectrogramData || currentNumBlocks === 0) return;

    const { gain, threshold, isolate } = STATE.analyzerParams;
    const height = NUM_NOTES * ANALYZER_CONFIG.PIXELS_PER_NOTE;
    
    offscreenCanvas.width = currentNumBlocks;
    offscreenCanvas.height = height;

    const imgData = offscreenCtx.createImageData(currentNumBlocks, height);
    const pixels = imgData.data;
    const logLevels = new Float32Array(NUM_NOTES);
    const LOG_FACTOR = 10000;

    for (let b = 0; b < currentNumBlocks; b++) {
        const blockOffset = b * NUM_NOTES;
        
        for (let n = 0; n < NUM_NOTES; n++) {
            const e = rawSpectrogramData[blockOffset + n] * LOG_FACTOR;
            const maxE = currentMaxEnergy * LOG_FACTOR;
            logLevels[n] = Math.log10(1 + e) / Math.log10(1 + maxE);
        }

        for (let n = 0; n < NUM_NOTES; n++) {
            let level = logLevels[n];
            
            if (isolate > 0) {
                let bgSum = 0, count = 0;
                const windowSize = 4;
                for (let d = -windowSize; d <= windowSize; d++) {
                    if (d !== 0 && n + d >= 0 && n + d < NUM_NOTES) {
                        bgSum += logLevels[n + d];
                        count++;
                    }
                }
                let bgAvg = count > 0 ? (bgSum / count) : 0;
                level = level - (bgAvg * isolate);
                if (level < 0) level = 0;
            }

            level = (level - threshold) * gain;
            
            // 描画最適化: 一定閾値以下のピクセルは透明（RGBA=0,0,0,0）にする
            if (level <= 0.05) {
                for (let p = 0; p < ANALYZER_CONFIG.PIXELS_PER_NOTE; p++) {
                    const y = height - 1 - (n * ANALYZER_CONFIG.PIXELS_PER_NOTE + p);
                    const idx = (y * currentNumBlocks + b) * 4;
                    pixels[idx] = 0; pixels[idx+1] = 0; pixels[idx+2] = 0; pixels[idx+3] = 0;
                }
                continue;
            }

            const color = getWaveToneColor(level);

            for (let p = 0; p < ANALYZER_CONFIG.PIXELS_PER_NOTE; p++) {
                const y = height - 1 - (n * ANALYZER_CONFIG.PIXELS_PER_NOTE + p);
                const idx = (y * currentNumBlocks + b) * 4;
                pixels[idx] = color[0]; 
                pixels[idx+1] = color[1]; 
                pixels[idx+2] = color[2]; 
                // opacityパラメータは描画時(renderer)にglobalAlphaで適用するためここでは255
                pixels[idx+3] = 255; 
            }
        }
    }
    
    offscreenCtx.putImageData(imgData, 0, 0);
}

export function hasSpectrogramData() {
    return rawSpectrogramData !== null && currentNumBlocks > 0;
}