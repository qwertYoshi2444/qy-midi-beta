const BLOCK_PER_SEC = 25;
const MIN_NOTE = 21;  // A0
const MAX_NOTE = 143; // B10
const NUM_NOTES = MAX_NOTE - MIN_NOTE + 1;

const BAND_LIMITS = [47, 71, 95, 143];

const PRESETS = {
  "0.5": [16384, 8192, 4096, 2048],
  "1.0": [32768, 16384, 8192, 4096],
  "2.0": [65536, 32768, 16384, 8192]
};

function fft(re, im) {
  const n = re.length;
  for (let i = 0, j = 0; i < n; i++) {
    if (j > i) {
      let tr = re[i], ti = im[i]; re[i] = re[j]; im[i] = im[j]; re[j] = tr; im[j] = ti;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) { j -= m; m >>= 1; }
    j += m;
  }
  for (let step = 1; step < n; step <<= 1) {
    const w_re = Math.cos(-Math.PI / step);
    const w_im = Math.sin(-Math.PI / step);
    for (let i = 0; i < n; i += step << 1) {
      let u_re = 1, u_im = 0;
      for (let j = 0; j < step; j++) {
        const t_re = u_re * re[i + j + step] - u_im * im[i + j + step];
        const t_im = u_re * im[i + j + step] + u_im * re[i + j + step];
        re[i + j + step] = re[i + j] - t_re; im[i + j + step] = im[i + j] - t_im;
        re[i + j] += t_re; im[i + j] += t_im;
        const next_u_re = u_re * w_re - u_im * w_im;
        const next_u_im = u_re * w_im + u_im * w_re;
        u_re = next_u_re; u_im = next_u_im;
      }
    }
  }
}

self.onmessage = function(e) {
  const { audioData, sampleRate, quality } = e.data;
  
  const presetSizes = PRESETS[quality] || PRESETS["1.0"];
  const hopSize = Math.floor(sampleRate / BLOCK_PER_SEC);
  const numBlocks = Math.floor(audioData.length / hopSize);
  
  const spectrogramData = new Float32Array(numBlocks * NUM_NOTES);
  let globalMaxEnergy = 0.0001;

  const fftBuffers = presetSizes.map(size => {
    const win = new Float32Array(size);
    for (let i = 0; i < size; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    
    const binToNote = new Int16Array(size / 2).fill(-1);
    for (let j = 1; j < size / 2; j++) {
      const freq = j * sampleRate / size;
      if (freq >= 25) {
        const note = Math.round(12 * Math.log2(freq / 440) + 69);
        if (note >= MIN_NOTE && note <= MAX_NOTE) binToNote[j] = note;
      }
    }
    return {
      size: size,
      re: new Float32Array(size),
      im: new Float32Array(size),
      win: win,
      binToNote: binToNote
    };
  });

  let b = 0;
  const totalWeight = presetSizes.reduce((sum, val) => sum + val, 0);
  const CHUNK_SIZE = Math.max(2, Math.floor(200000 / totalWeight));

  function processChunk() {
    const end = Math.min(b + CHUNK_SIZE, numBlocks);

    for (; b < end; b++) {
      const centerSample = b * hopSize;
      const blockOffset = b * NUM_NOTES;
      const blockNoteEnergy = new Float32Array(NUM_NOTES);

      for (let s = 0; s < presetSizes.length; s++) {
        const buffer = fftBuffers[s];
        const size = buffer.size;
        const halfSize = Math.floor(size / 2);
        const startSample = centerSample - halfSize;

        for (let i = 0; i < size; i++) {
          const idx = startSample + i;
          const sample = (idx >= 0 && idx < audioData.length) ? audioData[idx] : 0;
          buffer.re[i] = sample * buffer.win[i];
          buffer.im[i] = 0;
        }

        fft(buffer.re, buffer.im);

        const minNote = s === 0 ? MIN_NOTE : BAND_LIMITS[s - 1] + 1;
        const maxNote = BAND_LIMITS[s];

        for (let j = 1; j < size / 2; j++) {
          const note = buffer.binToNote[j];
          if (note >= minNote && note <= maxNote) {
            const energy = Math.sqrt(buffer.re[j] * buffer.re[j] + buffer.im[j] * buffer.im[j]) / size;
            const noteIdx = note - MIN_NOTE;
            if (energy > blockNoteEnergy[noteIdx]) {
              blockNoteEnergy[noteIdx] = energy;
            }
          }
        }
      }

      for (let n = 0; n < NUM_NOTES; n++) {
        const energy = blockNoteEnergy[n];
        spectrogramData[blockOffset + n] = energy;
        if (energy > globalMaxEnergy) {
          globalMaxEnergy = energy;
        }
      }
    }

    const progress = b / numBlocks;
    self.postMessage({ type: 'progress', progress: progress });

    if (b < numBlocks) {
      setTimeout(processChunk, 0);
    } else {
      self.postMessage({
        type: 'done',
        spectrogramData: spectrogramData,
        numBlocks: numBlocks,
        globalMaxEnergy: globalMaxEnergy
      }, [spectrogramData.buffer]); 
    }
  }

  processChunk();
};