import { STATE, getSelectedNotes, deleteSelectedNotes, performUndo, performRedo, saveHistory } from './state.js';
import { xToTick, getPitchAtY, getNoteAt, snapTick, getResizeHandleWidth } from './utils.js';
import { renderAll, startLerpAnimation } from './renderer.js'; 
import { DrawTool, SelectTool, MuteTool, DeleteTool, editState, resetEditState } from './tools.js';
import { copyNotes, cutNotes, pasteNotes } from './clipboard.js';
import { setTool, showToast, updateMobilePanel, setupTrackPanel } from './main.js';
import { initAudio, stopPreview, playPreview, stopAllSounds, startScheduler, stopReferenceAudio, playReferenceAudio, evaluateMuteSolo } from './audio-engine.js';
import { togglePlayback, syncPlaybackTime } from './playback.js';

let canvasGrid = null;
let canvasTimeline = null;
let isMiddleDragging = false;
let isTimelineDragging = false; 
let lastMouseX = 0;
let lastMouseY = 0;

let isPinching = false;
let lastPinchDistanceX = 0;
let lastPinchDistanceY = 0;
let lastPinchCenter = { centerX: 0, centerY: 0 };

const activeGridPointers = new Map();
let activeGridPointerId = null;
let activeGridMousePointerId = null;
let lastTouchX = 0;
let lastTouchY = 0;
let touchHoldTimer = null;
let isTouchEditing = false;

// ループバー操作用の状態変数
let isLoopDraggingStart = false;
let isLoopDraggingEnd = false;

// Timeline pointer / long-press state
let timelinePointerId = null;
let timelineLoopSnapshot = null;
let timelineTouchTimer = null;
let timelineTouchStartX = 0;
let timelineTouchStartY = 0;
let keyboardPreviewPointerId = null;
let keyboardPreviewPitch = -1;

function isEditingLocked() {
    const track = STATE.tracks.find(t => t.id === STATE.activeTrackId);
    return track && track.linkedTo !== null;
}

export function initEvents(gridCvs) {
    canvasGrid = gridCvs;
    canvasTimeline = document.getElementById('timeline-canvas');
    const keyCvs = document.getElementById('keyboard-canvas');

    // Capture the first trusted interaction before individual controls handle it.
    // This lets mobile browsers unlock AudioContext on the same gesture as the
    // first key/playback action, without an extra setup screen or button.
    document.addEventListener('pointerdown', initAudio, { capture: true, once: true });
    document.addEventListener('keydown', initAudio, { capture: true, once: true });

    if (canvasGrid) {
        canvasGrid.addEventListener('contextmenu', event => event.preventDefault());
        canvasGrid.addEventListener('pointerdown', onGridPointerDown);
        canvasGrid.addEventListener('wheel', onWheel, { passive: false });
        canvasGrid.addEventListener('lostpointercapture', event => finishGridPointer(event, true));
    }

    window.addEventListener('pointermove', onGlobalPointerMove);
    window.addEventListener('pointerup', event => onGlobalPointerEnd(event, false));
    window.addEventListener('pointercancel', event => onGlobalPointerEnd(event, true));
    window.addEventListener('lostpointercapture', event => onGlobalPointerEnd(event, true));
    window.addEventListener('keydown', onKeyDown);

    if (keyCvs) {
        const getKeyboardPitch = event => {
            const rect = keyCvs.getBoundingClientRect();
            const inside = event.clientX >= rect.left && event.clientX < rect.right
                && event.clientY >= rect.top && event.clientY < rect.bottom;
            if (!inside || rect.height <= 0) return -1;
            const canvasY = (event.clientY - rect.top) * (keyCvs.height / rect.height);
            return getPitchAtY(canvasY);
        };

        keyCvs.addEventListener('pointerdown', event => {
            if (event.button !== 0 || keyboardPreviewPointerId !== null) return;
            if (event.pointerType === 'touch') event.preventDefault();
            const pitch = getKeyboardPitch(event);
            if (pitch === -1) return;

            keyboardPreviewPointerId = event.pointerId;
            keyboardPreviewPitch = pitch;
            keyCvs.setPointerCapture?.(event.pointerId);
            playPreview(pitch, STATE.activeTrackId);
        });

        keyCvs.addEventListener('pointermove', event => {
            if (keyboardPreviewPointerId !== event.pointerId) return;
            if (event.pointerType === 'touch') event.preventDefault();
            const pitch = getKeyboardPitch(event);
            if (pitch === keyboardPreviewPitch) return;

            keyboardPreviewPitch = pitch;
            if (pitch === -1) stopPreview();
            else playPreview(pitch, STATE.activeTrackId);
        });

        const endKeyboardPreview = event => {
            if (keyboardPreviewPointerId !== event.pointerId) return;
            keyboardPreviewPointerId = null;
            keyboardPreviewPitch = -1;
            stopPreview();
        };
        keyCvs.addEventListener('pointerup', endKeyboardPreview);
        keyCvs.addEventListener('pointercancel', endKeyboardPreview);
        keyCvs.addEventListener('lostpointercapture', endKeyboardPreview);
    }

    if (canvasTimeline) {
        canvasTimeline.addEventListener('contextmenu', event => event.preventDefault());
        canvasTimeline.addEventListener('pointerdown', onTimelinePointerDown);
        canvasTimeline.addEventListener('lostpointercapture', event => finishTimelinePointer(event, true));
    }

    const btnPlay = document.getElementById('btn-play');
    if (btnPlay) btnPlay.addEventListener('click', togglePlayback);
}

function onGridPointerDown(event) {
    if (event.pointerType === 'touch') {
        event.preventDefault();
        activeGridPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        canvasGrid.setPointerCapture?.(event.pointerId);

        if (activeGridPointers.size >= 2) {
            clearGridTouchHold();
            if (isTouchEditing) {
                onMouseUp(makeTouchSynthEvent(lastTouchX, lastTouchY, event.pointerId));
            }
            activeGridPointerId = null;
            isTouchEditing = false;
            isPinching = true;
            resetEditState();
            STATE.selectionBox.active = false;
            const points = Array.from(activeGridPointers.values()).slice(0, 2);
            const info = getPinchInfo(points);
            lastPinchDistanceX = info.distX;
            lastPinchDistanceY = info.distY;
            lastPinchCenter = info;
            return;
        }

        if (isPinching) return;
        activeGridPointerId = event.pointerId;
        lastTouchX = event.clientX;
        lastTouchY = event.clientY;
        isTouchEditing = false;
        clearGridTouchHold();
        touchHoldTimer = setTimeout(() => {
            if (activeGridPointerId === event.pointerId && !isPinching) startTouchEdit();
        }, 80);
        return;
    }

    if (event.button !== 0 && event.button !== 1 && !(event.button === 2 && STATE.currentTool === 'draw')) return;
    activeGridMousePointerId = event.pointerId;
    canvasGrid.setPointerCapture?.(event.pointerId);
    onMouseDown(event);
}

function clearGridTouchHold() {
    if (touchHoldTimer) clearTimeout(touchHoldTimer);
    touchHoldTimer = null;
}

function makeTouchSynthEvent(clientX, clientY, pointerId = activeGridPointerId) {
    return {
        clientX, clientY, button: 0, buttons: 0,
        ctrlKey: false, shiftKey: false, altKey: false,
        pointerType: 'touch', pointerId
    };
}

function onGlobalPointerMove(event) {
    if (timelinePointerId === event.pointerId) {
        moveTimelinePointer(event);
        return;
    }
    if (activeGridPointers.has(event.pointerId)) {
        moveGridTouchPointer(event);
        return;
    }
    if (activeGridMousePointerId === event.pointerId) {
        onMouseMove(event);
        return;
    }
    // Keep mouse hover/cursor feedback when no pointer is captured for editing.
    if (event.pointerType === 'mouse' && canvasGrid?.contains(event.target)) onMouseMove(event);
}

function onGlobalPointerEnd(event, cancelled) {
    if (timelinePointerId === event.pointerId) {
        finishTimelinePointer(event, cancelled);
        return;
    }
    if (activeGridPointers.has(event.pointerId)) {
        finishGridPointer(event, cancelled);
        return;
    }
    if (activeGridMousePointerId === event.pointerId) {
        activeGridMousePointerId = null;
        onMouseUp({ ...event, button: isMiddleDragging ? 1 : 0 });
    }
}

function finishGridPointer(event, cancelled = false) {
    if (activeGridPointers.has(event.pointerId)) activeGridPointers.delete(event.pointerId);

    if (isPinching) {
        if (activeGridPointers.size === 0) {
            isPinching = false;
            activeGridPointerId = null;
            isTouchEditing = false;
            clearGridTouchHold();
        }
        return;
    }

    if (activeGridPointerId !== event.pointerId) return;
    clearGridTouchHold();
    const endX = Number.isFinite(event.clientX) ? event.clientX : lastTouchX;
    const endY = Number.isFinite(event.clientY) ? event.clientY : lastTouchY;
    if (!cancelled && !isTouchEditing) startTouchEdit();
    if (isTouchEditing) onMouseUp(makeTouchSynthEvent(endX, endY, event.pointerId));
    activeGridPointerId = null;
    isTouchEditing = false;
}

function moveGridTouchPointer(event) {
    const point = activeGridPointers.get(event.pointerId);
    if (!point) return;
    point.x = event.clientX;
    point.y = event.clientY;

    if (isPinching && activeGridPointers.size >= 2) {
        event.preventDefault();
        const info = getPinchInfo(Array.from(activeGridPointers.values()).slice(0, 2));
        const deltaX = info.centerX - lastPinchCenter.centerX;
        const deltaY = info.centerY - lastPinchCenter.centerY;
        STATE.targetScrollTick = Math.max(0, STATE.targetScrollTick - deltaX / STATE.targetZoomX);
        STATE.targetScrollPitch = Math.min(127, Math.max(10, STATE.targetScrollPitch + deltaY / STATE.targetZoomY));

        const rect = canvasGrid.getBoundingClientRect();
        const canvasX = info.centerX - rect.left;
        const canvasY = info.centerY - rect.top;

        if (lastPinchDistanceX > 15 && info.distX > 15) {
            const scaleX = info.distX / lastPinchDistanceX;
            const oldZoomX = STATE.targetZoomX;
            STATE.targetZoomX = Math.max(0.05, Math.min(10, STATE.targetZoomX * scaleX));
            STATE.targetScrollTick += (canvasX / oldZoomX) - (canvasX / STATE.targetZoomX);
        }
        if (lastPinchDistanceY > 15 && info.distY > 15) {
            const scaleY = info.distY / lastPinchDistanceY;
            const oldZoomY = STATE.targetZoomY;
            STATE.targetZoomY = Math.max(5, Math.min(50, STATE.targetZoomY * scaleY));
            STATE.targetScrollPitch -= (canvasY / oldZoomY) - (canvasY / STATE.targetZoomY);
        }

        lastPinchDistanceX = info.distX;
        lastPinchDistanceY = info.distY;
        lastPinchCenter = info;
        startLerpAnimation();
        return;
    }

    if (event.pointerId !== activeGridPointerId) return;
    const dx = Math.abs(event.clientX - lastTouchX);
    const dy = Math.abs(event.clientY - lastTouchY);
    if (!isTouchEditing && (dx > 10 || dy > 10)) {
        clearGridTouchHold();
        startTouchEdit();
    }
    if (isTouchEditing) {
        event.preventDefault();
        lastTouchX = event.clientX;
        lastTouchY = event.clientY;
        onMouseMove(makeTouchSynthEvent(lastTouchX, lastTouchY, event.pointerId));
    }
}

function getPinchInfo(points) {
    const dx = Math.abs(points[0].x - points[1].x);
    const dy = Math.abs(points[0].y - points[1].y);
    const distX = Math.max(10, dx);
    const distY = Math.max(10, dy);
    const centerX = (points[0].x + points[1].x) / 2;
    const centerY = (points[0].y + points[1].y) / 2;
    return { distX, distY, centerX, centerY };
}

function startTouchEdit() {
    if (isTouchEditing || activeGridPointerId === null) return;
    isTouchEditing = true;
    onMouseDown(makeTouchSynthEvent(lastTouchX, lastTouchY));
}

function onTimelinePointerDown(event) {
    if (event.button === 1) {
        event.preventDefault();
        timelinePointerId = event.pointerId;
        timelineLoopSnapshot = { start: STATE.loopStart, end: STATE.loopEnd };
        canvasTimeline.setPointerCapture?.(event.pointerId);
        handleTimelineMiddleDown(event.clientX);
        return;
    }
    if (event.button !== 0) return;

    event.preventDefault();
    timelinePointerId = event.pointerId;
    timelineLoopSnapshot = { start: STATE.loopStart, end: STATE.loopEnd };
    canvasTimeline.setPointerCapture?.(event.pointerId);
    handleTimelinePointerDown(event.clientX, event.clientY, event.pointerType === 'touch');

    if (event.pointerType === 'touch') {
        timelineTouchStartX = event.clientX;
        timelineTouchStartY = event.clientY;
        clearTimelineTouchTimer();
        timelineTouchTimer = setTimeout(() => {
            if (timelinePointerId !== event.pointerId) return;
            isTimelineDragging = false;
            const rect = canvasTimeline.getBoundingClientRect();
            const rawTick = xToTick(timelineTouchStartX - rect.left);
            const distStart = Math.abs(rawTick - STATE.loopStart);
            const distEnd = Math.abs(rawTick - STATE.loopEnd);
            if (distStart <= distEnd) isLoopDraggingStart = true;
            else isLoopDraggingEnd = true;
            applyLoopDrag(timelineTouchStartX);
        }, 400);
    }
}

function moveTimelinePointer(event) {
    if (timelineTouchTimer) {
        const dx = Math.abs(event.clientX - timelineTouchStartX);
        const dy = Math.abs(event.clientY - timelineTouchStartY);
        if (dx > 10 || dy > 10) clearTimelineTouchTimer();
    }
    if (isTimelineDragging || isLoopDraggingStart || isLoopDraggingEnd) {
        if (event.pointerType === 'touch') event.preventDefault();
        onMouseMove({ clientX: event.clientX, clientY: event.clientY, button: event.button, pointerType: event.pointerType });
    }
}

function clearTimelineTouchTimer() {
    if (timelineTouchTimer) clearTimeout(timelineTouchTimer);
    timelineTouchTimer = null;
}

function finishTimelinePointer(event, cancelled = false) {
    if (timelinePointerId !== event.pointerId) return;
    clearTimelineTouchTimer();
    if (cancelled) {
        isTimelineDragging = false;
        isLoopDraggingStart = false;
        isLoopDraggingEnd = false;
        isMiddleDragging = false;
        if (timelineLoopSnapshot) {
            STATE.loopStart = timelineLoopSnapshot.start;
            STATE.loopEnd = timelineLoopSnapshot.end;
            renderAll();
        }
        document.body.style.cursor = 'default';
    } else {
        onMouseUp({ clientX: event.clientX, clientY: event.clientY, button: event.button, pointerType: event.pointerType });
    }
    timelinePointerId = null;
    timelineLoopSnapshot = null;
}

function handleTimelineMiddleDown(clientX) {
    const rect = canvasTimeline.getBoundingClientRect();
    const mouseX = clientX - rect.left;
    const rawTick = xToTick(mouseX);
    
    const distStart = Math.abs(rawTick - STATE.loopStart);
    const distEnd = Math.abs(rawTick - STATE.loopEnd);
    
    if (distStart <= distEnd) {
        isLoopDraggingStart = true;
    } else {
        isLoopDraggingEnd = true;
    }
    
    applyLoopDrag(clientX);
}

function handleTimelinePointerDown(clientX, clientY, isTouch) {
    if (!canvasTimeline) return;
    isTimelineDragging = true;
    updatePlayheadFromMouse(clientX);
}

function applyLoopDrag(clientX) {
    if (!canvasTimeline) return;
    const rect = canvasTimeline.getBoundingClientRect();
    const mouseX = clientX - rect.left;
    const rawTick = xToTick(mouseX);
    
    const snapVal = STATE.snap > 0 ? STATE.snap : STATE.ppq;
    const snappedTick = Math.max(0, Math.round(rawTick / snapVal) * snapVal);

    if (isLoopDraggingStart) {
        if (snappedTick < STATE.loopEnd - snapVal) {
            STATE.loopStart = snappedTick;
        }
    } else if (isLoopDraggingEnd) {
        if (snappedTick > STATE.loopStart + snapVal) {
            STATE.loopEnd = snappedTick;
        }
    }
    renderAll();
}

function updatePlayheadFromMouse(clientX) {
    if (!canvasTimeline) return;
    const rect = canvasTimeline.getBoundingClientRect();
    const mouseX = clientX - rect.left;
    const rawTick = xToTick(mouseX);
    
    STATE.playheadTick = Math.max(0, snapTick(rawTick, false));
    
    if (STATE.isPlaying) {
        syncPlaybackTime();
        stopAllSounds();
        stopReferenceAudio(); 
        startScheduler();
        playReferenceAudio(STATE.playheadTick); 
    }
    
    renderAll();
}

function onMouseDown(e) {
    if (!canvasGrid || isPinching) return;
    const rect = canvasGrid.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
        return; 
    }

    lastMouseX = e.clientX; 
    lastMouseY = e.clientY;
    STATE.activeEditorSurface = 'canvas';

    if (e.button === 1) {
        isMiddleDragging = true;
        document.body.style.cursor = 'grabbing';
        if (e.preventDefault) e.preventDefault(); 
        return;
    }

    if (isEditingLocked()) return; 

    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    if (STATE.currentTool === 'draw') DrawTool.onMouseDown(e, mouseX, mouseY);
    else if (STATE.currentTool === 'select') SelectTool.onMouseDown(e, mouseX, mouseY);
    else if (STATE.currentTool === 'mute') MuteTool.onMouseDown(e, mouseX, mouseY);
    else if (STATE.currentTool === 'delete') DeleteTool.onMouseDown(e, mouseX, mouseY);

    renderAll();
}

function onMouseMove(e) {
    if (isLoopDraggingStart || isLoopDraggingEnd) {
        applyLoopDrag(e.clientX);
        return;
    }

    if (isTimelineDragging) {
        updatePlayheadFromMouse(e.clientX);
        return;
    }

    if (isMiddleDragging) {
        const dx = e.clientX - lastMouseX;
        const dy = e.clientY - lastMouseY;
        STATE.targetScrollTick = Math.max(0, STATE.targetScrollTick - dx / STATE.targetZoomX);
        STATE.targetScrollPitch = Math.min(127, Math.max(10, STATE.targetScrollPitch + dy / STATE.targetZoomY));
        lastMouseX = e.clientX; 
        lastMouseY = e.clientY;
        startLerpAnimation();
        return;
    }

    if (!canvasGrid || isPinching) return;
    const rect = canvasGrid.getBoundingClientRect();
    const mouseX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const mouseY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const rawTick = xToTick(mouseX);
    const pitch = getPitchAtY(mouseY);

    if (isEditingLocked()) {
        updateCursor(mouseX, mouseY, rawTick);
        return;
    }

    if (STATE.currentTool === 'draw') DrawTool.onMouseMove(e, mouseX, mouseY, rawTick, pitch);
    else if (STATE.currentTool === 'select') SelectTool.onMouseMove(e, mouseX, mouseY);
    else if (STATE.currentTool === 'mute') MuteTool.onMouseMove(e, mouseX, mouseY);
    else if (STATE.currentTool === 'delete') DeleteTool.onMouseMove(e, mouseX, mouseY);

    updateCursor(mouseX, mouseY, rawTick);
    renderAll();
}

function onMouseUp(e) {
    stopPreview();

    if (isLoopDraggingStart || isLoopDraggingEnd) {
        isLoopDraggingStart = false;
        isLoopDraggingEnd = false;
        if (e && e.button === 1) {
            document.body.style.cursor = 'default';
        }
        return;
    }

    if (isTimelineDragging) {
        isTimelineDragging = false;
        return;
    }

    if (e && e.button === 1) {
        isMiddleDragging = false;
        document.body.style.cursor = 'default';
        return;
    }

    if (!isEditingLocked() && !isPinching) {
        if (STATE.currentTool === 'draw') DrawTool.onMouseUp();
        else if (STATE.currentTool === 'select') SelectTool.onMouseUp();
        else if (STATE.currentTool === 'mute') MuteTool.onMouseUp();
        else if (STATE.currentTool === 'delete') DeleteTool.onMouseUp();
    }

    if (canvasGrid && !isPinching && e) {
        const rect = canvasGrid.getBoundingClientRect();
        const mouseX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const mouseY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
        updateCursor(mouseX, mouseY, xToTick(mouseX));
    }
    
    renderAll();
    updateMobilePanel(); 
}

function updateCursor(mouseX, mouseY, rawTick) {
    if (isMiddleDragging || editState.action || isTimelineDragging || isLoopDraggingStart || isLoopDraggingEnd) return;
    if (!canvasGrid) return;
    
    if (isEditingLocked()) {
        canvasGrid.style.cursor = 'not-allowed';
        return;
    }

    if (STATE.currentTool !== 'draw') return;

    const hoveredNote = getNoteAt(mouseX, mouseY);
    if (hoveredNote) {
        const handleWidthPixels = getResizeHandleWidth(hoveredNote.duration, STATE.zoomX);
        if (handleWidthPixels > 0) {
            const edgeHitTicks = handleWidthPixels / STATE.zoomX;
            const noteEndTick = hoveredNote.tick + hoveredNote.duration;
            const hitMarginTicks = 5 / STATE.zoomX;
            
            if (rawTick >= noteEndTick - edgeHitTicks && rawTick <= noteEndTick + hitMarginTicks) {
                canvasGrid.style.cursor = 'ew-resize';
                return;
            }
        }
        canvasGrid.style.cursor = 'move';
    } else {
        canvasGrid.style.cursor = 'crosshair';
    }
}

function onWheel(e) {
    e.preventDefault();
    const mouseX = e.offsetX, mouseY = e.offsetY;
    
    const targetTick = (mouseX / STATE.targetZoomX) + STATE.targetScrollTick;
    const targetPitch = STATE.targetScrollPitch - (mouseY / STATE.targetZoomY);

    if (e.ctrlKey) {
        STATE.targetZoomX *= e.deltaY > 0 ? 0.8 : 1.25;
        if (STATE.targetZoomX < 0.05) STATE.targetZoomX = 0.05; 
        if (STATE.targetZoomX > 10) STATE.targetZoomX = 10;
        STATE.targetScrollTick = Math.max(0, targetTick - (mouseX / STATE.targetZoomX));
    } else if (e.altKey) {
        STATE.targetZoomY *= e.deltaY > 0 ? 0.9 : 1.1;
        if (STATE.targetZoomY < 5) STATE.targetZoomY = 5; 
        if (STATE.targetZoomY > 50) STATE.targetZoomY = 50;
        STATE.targetScrollPitch = Math.min(127, targetPitch + (mouseY / STATE.targetZoomY));
    } else {
        STATE.targetScrollPitch = Math.min(127, Math.max(10, STATE.targetScrollPitch + (e.deltaY > 0 ? -2 : 2)));
    }
    
    startLerpAnimation();
}

function onKeyDown(e) {
    // Space must be consumed even while a toolbar button has focus. During REC,
    // transport stop/start is intentionally ignored.
    if (e.code === 'Space') {
        e.preventDefault();
        if (!STATE.isRecording && !STATE.isCountingIn) togglePlayback();
        return;
    }

    // Modal/workspace controls own their keyboard interaction; do not trigger editor shortcuts behind them.
    if (e.target?.closest?.('#workspace-modal.show')) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName) || e.target?.isContentEditable) return;
    if (STATE.isCountingIn) return;

    // Undo / Redo のキーボードショートカット処理
    if (e.ctrlKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (STATE.isRecording) return;
        if (e.shiftKey) {
            const msg = performRedo();
            if (msg) showToast(msg);
        } else {
            const msg = performUndo();
            if (msg) showToast(msg);
        }
        // UIとオーディオエンジンの状態を即時更新
        setupTrackPanel();
        evaluateMuteSolo();
        renderAll();
        updateMobilePanel();
        return; 
    }

    // Tool and loop shortcuts now require Shift so the unmodified number/letter
    // keys remain available to the QWERTY performance keyboard.
    if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.code === 'Digit1') { e.preventDefault(); setTool('draw'); return; }
        if (e.code === 'Digit2') { e.preventDefault(); setTool('select'); return; }
        if (e.code === 'Digit3') { e.preventDefault(); setTool('mute'); return; }
        if (e.code === 'Digit4') { e.preventDefault(); setTool('delete'); return; }
        if (e.code === 'KeyL') {
            e.preventDefault();
            const btnLoop = document.getElementById('btn-loop');
            if (btnLoop && !STATE.isRecording && !STATE.isCountingIn) btnLoop.click();
            return;
        }
    }

    if (isEditingLocked()) return; 

    if (e.ctrlKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        STATE.notes.forEach(n => n.selected = true);
        renderAll();
        updateMobilePanel();
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
        const selected = getSelectedNotes();
        if (selected.length > 0) {
            deleteSelectedNotes();
            saveHistory("Delete Selected");
            renderAll();
            updateMobilePanel();
        }
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'c') { copyNotes(); showToast("Copied"); }
    if (e.ctrlKey && e.key.toLowerCase() === 'x') { cutNotes(); renderAll(); updateMobilePanel(); showToast("Cut"); }
    if (e.ctrlKey && e.key.toLowerCase() === 'v') { pasteNotes(); renderAll(); updateMobilePanel(); showToast("Pasted"); }
    
    if (e.ctrlKey && e.key === 'ArrowUp') { shiftPitch(12); e.preventDefault(); }
    if (e.ctrlKey && e.key === 'ArrowDown') { shiftPitch(-12); e.preventDefault(); }
    if (e.shiftKey && e.key === 'ArrowUp') { shiftPitch(1); e.preventDefault(); }
    if (e.shiftKey && e.key === 'ArrowDown') { shiftPitch(-1); e.preventDefault(); }
}

export function shiftPitch(amount) {
    const selected = getSelectedNotes();
    if (selected.length === 0) return;
    const activeTrack = STATE.activeTrackId;
    
    selected.forEach(n => {
        n.pitch = Math.min(127, Math.max(0, n.pitch + amount));
    });
    
    playPreview(selected[0].pitch, activeTrack);
    setTimeout(() => stopPreview(), 200);
    
    saveHistory(`Transpose (${amount > 0 ? '+' : ''}${amount})`);
    renderAll();
}