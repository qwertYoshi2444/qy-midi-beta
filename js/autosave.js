import { createProjectData, applyProjectData, getProjectFingerprint, refreshProjectUI, isProjectDirty } from './project-io.js';
import { initHistory } from './state.js';

const DB_NAME = 'qym-local-recovery';
const STORE_NAME = 'recovery';
const RECORD_ID = 'latest';
let dbPromise = null;
let debounceHandle = null;
let lastScheduledFingerprint = '';
let callbacks = { renderAll: () => {}, setupTrackPanel: () => {}, showToast: () => {} };

function openDatabase() {
    if (!('indexedDB' in window)) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(resolve => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => { console.warn('Autosave database is unavailable.', request.error); resolve(null); };
    });
    return dbPromise;
}

async function writeRecovery(record) {
    const db = await openDatabase();
    if (!db) return false;
    return new Promise(resolve => {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put(record);
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => { console.warn('Autosave failed.', transaction.error); resolve(false); };
    });
}

async function readRecovery() {
    const db = await openDatabase();
    if (!db) return null;
    return new Promise(resolve => {
        const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(RECORD_ID);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => resolve(null);
    });
}

async function clearRecovery() {
    lastScheduledFingerprint = '';
    clearTimeout(debounceHandle);
    const db = await openDatabase();
    if (!db) return;
    await new Promise(resolve => {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).delete(RECORD_ID);
        transaction.oncomplete = transaction.onerror = () => resolve();
    });
}

async function persistRecovery() {
    const fingerprint = getProjectFingerprint();
    if (!fingerprint || fingerprint === lastScheduledFingerprint) return;
    lastScheduledFingerprint = fingerprint;
    try {
        const data = await createProjectData(true);
        // Do not write a stale snapshot if the user edited during audio serialization.
        if (fingerprint !== getProjectFingerprint()) return;
        const written = await writeRecovery({ id: RECORD_ID, savedAt: new Date().toISOString(), fingerprint, data });
        if (written && !isProjectDirty()) await clearRecovery();
    } catch (error) {
        lastScheduledFingerprint = '';
        console.warn('Could not create recovery data.', error);
    }
}

export async function initAutosave(options = {}) {
    callbacks = { ...callbacks, ...options };
    const existing = await readRecovery();
    if (existing?.data && existing.fingerprint && existing.fingerprint !== getProjectFingerprint()) {
        const date = existing.savedAt ? new Date(existing.savedAt).toLocaleString() : 'an earlier session';
        const restore = window.confirm(`A recovery copy from ${date} is available. Restore it?`);
        if (restore) {
            try {
                await applyProjectData(existing.data);
                initHistory();
                refreshProjectUI();
                callbacks.showToast('Recovered autosaved project');
                // Recovered content intentionally remains dirty until explicitly saved.
                lastScheduledFingerprint = getProjectFingerprint();
            } catch (error) {
                console.error(error);
                window.alert(`Could not restore recovery data: ${error.message}`);
            }
        } else {
            await clearRecovery();
        }
    }

    window.addEventListener('qym:project-dirty-change', event => {
        if (!event.detail?.dirty) return;
        clearTimeout(debounceHandle);
        debounceHandle = setTimeout(persistRecovery, 1800);
    });
    window.addEventListener('qym:project-saved', clearRecovery);
    window.addEventListener('qym:project-loaded', clearRecovery);
    window.addEventListener('qym:new-project', clearRecovery);
}
