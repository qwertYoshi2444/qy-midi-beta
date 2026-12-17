/**
 * Data catalog for Generator pattern / voicing choices.
 * Keep engine-facing fields (id, label, type, sequence, octavePattern) stable.
 * Preview-only fields are consumed by preset-picker.js and do not affect MIDI output.
 */
export const ARPEGGIO_PATTERNS = [
    { id: 'up', label: 'Up', section: 'Direction', type: 'dynamic', meta: 'C4–E4–G4–C5–E5–G5', previewSteps: [0, 4, 7, 12, 16, 19] },
    { id: 'down', label: 'Down', section: 'Direction', type: 'dynamic', meta: 'G5–E5–C5–G4–E4–C4', previewSteps: [19, 16, 12, 7, 4, 0] },
    { id: 'up-down', label: 'Up & Down', section: 'Direction', type: 'dynamic', meta: 'Repeat turns', previewSteps: [0, 4, 7, 12, 12, 7, 4, 0] },
    { id: 'down-up', label: 'Down & Up', section: 'Direction', type: 'dynamic', meta: 'Repeat turns', previewSteps: [12, 7, 4, 0, 0, 4, 7, 12] },
    { id: 'up-down-no-repeat', label: 'Up & Down (No Repeat)', section: 'Direction', type: 'dynamic', meta: 'No repeat turns', previewSteps: [0, 4, 7, 12, 7, 4, 0] },
    { id: 'down-up-no-repeat', label: 'Down & Up (No Repeat)', section: 'Direction', type: 'dynamic', meta: 'No repeat turns', previewSteps: [12, 7, 4, 0, 4, 7, 12] },
    { id: 'outside-in', label: 'Outside In', section: 'Order & Spread', pickerOrder: 1, type: 'dynamic', meta: 'C4–G5–E4–E5–G4–C5', previewSteps: [0, 19, 4, 16, 7, 12] },
    { id: 'inside-out', label: 'Inside Out', section: 'Order & Spread', pickerOrder: 2, type: 'dynamic', meta: 'G4–C5–E4–E5–C4–G5', previewSteps: [7, 12, 4, 16, 0, 19] },
    { id: 'random', label: 'Random', section: 'Order & Spread', pickerOrder: 9, type: 'dynamic', meta: 'Shuffled tones', previewSteps: [7, 19, 0, 16, 4, 12], dashed: true },
    { id: 'as-played', label: 'As Played', section: 'Order & Spread', pickerOrder: 8, type: 'dynamic', meta: 'Input sequence', previewSteps: [4, 12, 0, 7, 16, 4] },
    { id: 'octave-jump', label: 'Octave Jump', section: 'Order & Spread', pickerOrder: 7, type: 'dynamic', meta: '+12 semitone jump', previewSteps: [0, 12, 4, 16, 7, 19] },
    { id: 'wide-up', label: 'Wide Up', section: 'Order & Spread', pickerOrder: 3, type: 'dynamic', meta: 'C4–E5–E4–G5–G4–C6', previewSteps: [0, 16, 4, 19, 7, 24] },
    { id: 'wide-down', label: 'Wide Down', section: 'Order & Spread', pickerOrder: 4, type: 'dynamic', meta: 'C6–G4–G5–E4–E5–C4', previewSteps: [24, 7, 19, 4, 16, 0] },
    { id: 'skip-up', label: 'Skip Up', section: 'Order & Spread', pickerOrder: 5, type: 'dynamic', meta: 'C4–G4–E4–C5–G4–E5', previewSteps: [0, 7, 4, 12, 7, 16] },
    { id: 'skip-down', label: 'Skip Down', section: 'Order & Spread', pickerOrder: 6, type: 'dynamic', meta: 'E5–G4–C5–E4–G4–C4', previewSteps: [16, 7, 12, 4, 7, 0] },
    { id: 'root-fifth', label: '1–5–1–5', section: 'Figure & Pulse', type: 'sequence', sequence: [-5, -4, -5, -4], meta: 'C4–G4 (0 / +7)', previewSteps: [0, 7, 0, 7, 0, 7] },
    { id: 'one-five-three-five', label: '1–5–3–5', section: 'Figure & Pulse', type: 'sequence', sequence: [0, 2, 1, 2], meta: 'C4–G4–E4–G4', previewSteps: [0, 7, 4, 7, 0, 7, 4, 7] },
    { id: 'one-three-five-three', label: '1–3–5–3', section: 'Figure & Pulse', type: 'sequence', sequence: [0, 1, 2, 1], meta: 'C4–E4–G4–E4', previewSteps: [0, 4, 7, 4, 0, 4, 7, 4] },
    { id: 'one-five-eight-five', label: '1–5–8–5', section: 'Figure & Pulse', type: 'sequence', sequence: [-5, -4, -5, -4], octavePattern: [0, 0, 1, 0], meta: 'C4–G4–C5–G4', previewSteps: [0, 7, 12, 7, 0, 7, 12, 7] },
    { id: 'alberti', label: 'Alberti Bass', section: 'Figure & Pulse', type: 'sequence', sequence: [0, 2, 1, 2], meta: 'C4–G4–E4–G4', previewSteps: [0, 7, 4, 7, 0, 7, 4, 7] },
    { id: 'broken-chord', label: 'Broken Chord', section: 'Figure & Pulse', type: 'sequence', sequence: [0, 1, 2, 1, 0, 1, 2, 1], meta: 'C4–G4–E4–C5–G4–E5', previewSteps: [0, 7, 4, 12, 7, 16] },
    { id: 'alternating', label: 'Alternating Low / High', section: 'Figure & Pulse', type: 'sequence', sequence: [0, -1], meta: 'C4 anchor + top', previewSteps: [0, 19, 0, 16, 0, 12] },
    { id: 'pendulum', label: 'Pendulum', section: 'Figure & Pulse', type: 'sequence', sequence: [0, 2, 1, 3, 2, 4, 3, 5], meta: 'Expanding swing', previewSteps: [7, 12, 4, 16, 0, 19] },
    { id: 'bass-plus-arp', label: 'Bass + Arpeggio', section: 'Figure & Pulse', type: 'sequence', sequence: [-2, 0, 1, 2, 1, 2], meta: 'C4 bass + upper', previewSteps: [[0, 12], 16, 19, [0, 12], 16, 19] },
    { id: 'chord-pulse', label: 'Chord Pulse', section: 'Figure & Pulse', type: 'sequence', sequence: [-3, -3, -3, -3], meta: 'C4+E4+G4 stack', previewSteps: [[0, 4, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]] },
    { id: 'fifths-pulse', label: 'Fifths Pulse', section: 'Figure & Pulse', type: 'sequence', sequence: [-5, -4, -5, -4, -5, -4], meta: 'C4+G4 (0 / +7)', previewSteps: [[0, 7], [0, 7], [0, 7], [0, 7]] }
];

/** C Major / Cmaj7 reference voicings; values are semitone offsets from C4. */
export const VOICING_PRESETS = [
    { id: 'basic', label: 'Basic', section: 'Standard', meta: 'C4 · E4 · G4', notes: [0, 4, 7], generator: { type: 'close' } },
    { id: 'close', label: 'Close', section: 'Standard', meta: 'C4 · E4 · G4 · B4', notes: [0, 4, 7, 11], generator: { type: 'close' } },
    { id: 'open', label: 'Open', section: 'Standard', meta: 'C4 · G4 · E5 · B5', notes: [0, 7, 16, 23], generator: { type: 'alternate-octave' } },
    { id: 'spread', label: 'Spread', section: 'Standard', meta: 'C4·C5·G5·E6·B6', notes: [0, 12, 19, 28, 35], generator: { type: 'spread-octave' } },
    { id: 'drop2', label: 'Drop 2', section: 'Jazz / Drop', drop: [7, -5], meta: 'G3 · C4 · E4 · B4', notes: [-5, 0, 4, 11], ghost: [7], generator: { type: 'drop', voiceFromTop: 2, minimumVoices: 4 } },
    { id: 'drop3', label: 'Drop 3', section: 'Jazz / Drop', drop: [4, -8], meta: 'E3 · C4 · G4 · B4', notes: [-8, 0, 7, 11], ghost: [4], generator: { type: 'drop', voiceFromTop: 3, minimumVoices: 4, fallbackIndex: 1 } },
    { id: 'shell', label: 'Shell', section: 'Jazz / Drop', meta: 'C4 · E4 · B4', notes: [0, 4, 11], ghost: [7], generator: { type: 'shell' } },
    { id: 'rootless', label: 'Rootless', section: 'Jazz / Drop', meta: 'E4 · G4 · B4 · D5', notes: [4, 7, 11, 14], ghost: [0], generator: { type: 'rootless' } },
    { id: 'power', label: 'Power', section: 'Interval / Custom', meta: 'C4 · G4 · C5', notes: [0, 7, 12], generator: { type: 'fixed', intervals: [0, 7, 12] } },
    { id: 'octave', label: 'Octave', section: 'Interval / Custom', meta: 'C4 · C5 · C6', notes: [0, 12, 24], generator: { type: 'octave-stack', intervals: [0, 12, 24] } },
    { id: 'custom', label: 'Custom', section: 'Interval / Custom', meta: 'Custom intervals', notes: [0, 4, 7], isCustom: true, generator: { type: 'custom' } }
];
