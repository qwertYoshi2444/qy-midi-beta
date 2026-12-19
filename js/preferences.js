const STORAGE_KEY = 'qym.preferences.v1';

export const DEFAULT_PREFERENCES = Object.freeze({
    snap: 24,
    defaultVelocity: 100,
    defaultNoteDuration: 24,
    controllerMode: 'velocity',
    controllerLaneHeight: 126,
    controllerLaneOpen: true,
    mobilePanelExpanded: false,
    playbackRate: 1,
    metronomeEnabled: false,
    metronomeVolume: 50,
    countInEnabled: false
});

let preferences = { ...DEFAULT_PREFERENCES };

export function loadPreferences() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) preferences = { ...DEFAULT_PREFERENCES, ...JSON.parse(raw) };
    } catch (error) {
        console.warn('Could not read preferences; defaults will be used.', error);
        preferences = { ...DEFAULT_PREFERENCES };
    }
    sanitizePreferences();
    return getPreferences();
}

function sanitizePreferences(target = preferences) {
    target.snap = [384, 96, 48, 24, 12, 6, 4, 0].includes(Number(target.snap)) ? Number(target.snap) : DEFAULT_PREFERENCES.snap;
    target.defaultVelocity = Math.max(1, Math.min(127, Math.round(Number(target.defaultVelocity) || 100)));
    target.defaultNoteDuration = Math.max(1, Math.min(1536, Math.round(Number(target.defaultNoteDuration) || 24)));
    target.controllerMode = ['velocity', 'pan', 'pitchBend'].includes(target.controllerMode) ? target.controllerMode : 'velocity';
    target.controllerLaneHeight = Math.max(80, Math.min(420, Math.round(Number(target.controllerLaneHeight) || 126)));
    target.controllerLaneOpen = Boolean(target.controllerLaneOpen);
    target.mobilePanelExpanded = Boolean(target.mobilePanelExpanded);
    target.playbackRate = Math.max(0.25, Math.min(2, Number(target.playbackRate) || 1));
    target.metronomeEnabled = Boolean(target.metronomeEnabled);
    const metronomeVolume = Number(target.metronomeVolume ?? DEFAULT_PREFERENCES.metronomeVolume);
    target.metronomeVolume = Math.max(0, Math.min(100, Math.round(Number.isFinite(metronomeVolume) ? metronomeVolume : DEFAULT_PREFERENCES.metronomeVolume)));
    target.countInEnabled = Boolean(target.countInEnabled);
}

export function sanitizePreferenceValues(values = {}) {
    const normalized = { ...DEFAULT_PREFERENCES, ...(values && typeof values === 'object' ? values : {}) };
    sanitizePreferences(normalized);
    return normalized;
}

export function getPreferences() {
    return { ...preferences };
}

function persistPreferences() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch (error) {
        console.warn('Could not persist preferences.', error);
    }
    window.dispatchEvent(new CustomEvent('qym:preferences-changed', { detail: getPreferences() }));
}

export function applyPreferences(values) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) return false;
    const updates = {};
    Object.keys(DEFAULT_PREFERENCES).forEach(key => {
        if (Object.prototype.hasOwnProperty.call(values, key)) updates[key] = values[key];
    });
    preferences = sanitizePreferenceValues({ ...preferences, ...updates });
    persistPreferences();
    return true;
}

export function updatePreference(key, value) {
    if (!(key in DEFAULT_PREFERENCES)) return false;
    return applyPreferences({ [key]: value });
}

export function resetPreferences() {
    preferences = { ...DEFAULT_PREFERENCES };
    try { localStorage.removeItem(STORAGE_KEY); } catch (error) { console.warn(error); }
    window.dispatchEvent(new CustomEvent('qym:preferences-changed', { detail: getPreferences() }));
    return getPreferences();
}
