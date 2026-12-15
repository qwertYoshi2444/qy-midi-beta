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

function sanitizePreferences() {
    preferences.snap = [384, 96, 48, 24, 12, 6, 4, 0].includes(Number(preferences.snap)) ? Number(preferences.snap) : DEFAULT_PREFERENCES.snap;
    preferences.defaultVelocity = Math.max(1, Math.min(127, Math.round(Number(preferences.defaultVelocity) || 100)));
    preferences.defaultNoteDuration = Math.max(1, Math.min(1536, Math.round(Number(preferences.defaultNoteDuration) || 24)));
    preferences.controllerMode = ['velocity', 'pan', 'pitchBend'].includes(preferences.controllerMode) ? preferences.controllerMode : 'velocity';
    preferences.controllerLaneHeight = Math.max(80, Math.min(420, Math.round(Number(preferences.controllerLaneHeight) || 126)));
    preferences.controllerLaneOpen = Boolean(preferences.controllerLaneOpen);
    preferences.mobilePanelExpanded = Boolean(preferences.mobilePanelExpanded);
    preferences.playbackRate = Math.max(0.25, Math.min(2, Number(preferences.playbackRate) || 1));
    preferences.metronomeEnabled = Boolean(preferences.metronomeEnabled);
    const metronomeVolume = Number(preferences.metronomeVolume ?? DEFAULT_PREFERENCES.metronomeVolume);
    preferences.metronomeVolume = Math.max(0, Math.min(100, Math.round(Number.isFinite(metronomeVolume) ? metronomeVolume : DEFAULT_PREFERENCES.metronomeVolume)));
    preferences.countInEnabled = Boolean(preferences.countInEnabled);
}

export function getPreferences() {
    return { ...preferences };
}

export function updatePreference(key, value) {
    if (!(key in DEFAULT_PREFERENCES)) return false;
    preferences[key] = value;
    sanitizePreferences();
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    } catch (error) {
        console.warn('Could not persist preferences.', error);
    }
    window.dispatchEvent(new CustomEvent('qym:preferences-changed', { detail: getPreferences() }));
    return true;
}

export function resetPreferences() {
    preferences = { ...DEFAULT_PREFERENCES };
    try { localStorage.removeItem(STORAGE_KEY); } catch (error) { console.warn(error); }
    window.dispatchEvent(new CustomEvent('qym:preferences-changed', { detail: getPreferences() }));
    return getPreferences();
}
