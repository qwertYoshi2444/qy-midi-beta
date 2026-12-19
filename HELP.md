# Overview

## Getting Started

*Project layout and the main editing workflow*

QwertY MIDI Editor is organized around a piano roll, a track panel, and a controller lane. The top menu contains file operations and editing commands; the toolbar contains transport, editing tools, and project-wide controls.

> **Project formats:** The current project can be exported as a standard MIDI file. Use the native QYM project format to preserve editor-specific track and controller data.

### Typical workflow

1. Select a track in the track panel.
2. Create or edit notes in the piano roll.
3. Use the Controller Lane to edit Velocity, Pan, or Pitch Bend.
4. Use Play/Stop to audition the arrangement.
5. Save the project to preserve the complete editing state.

# Editing

## Piano Roll

*Note placement, pitch and duration*

### Creating notes

Choose the Draw tool and click or drag in the piano roll to create notes. New notes use the configured default Velocity and note length. The Snap setting controls the grid resolution used by editing operations.

### Selecting and moving

Use the Select tool to select notes. Drag selected notes to move them in time and pitch. Use multi-selection when editing a group of notes.

### Deleting and muting

The Delete tool and the Delete key remove selected notes. The Mute tool toggles note mute state without removing the note.

### Zoom and navigation

Use the horizontal and vertical scroll controls to navigate the arrangement. The mouse wheel and modifier-assisted wheel gestures provide additional navigation where supported.

## Quantize

*Align note start positions to a rhythmic grid*

Choose **Quantize...** from an independent track's context menu. Select 1/64, 1/32, 1/16, 1/8 or 1/4 and confirm the operation. Quantize changes note start positions only; note duration, pitch and Velocity are preserved. The operation is recorded in Undo history. Linked tracks cannot be quantized directly.

## Tracks

*Manage tracks and their playback properties*

### Track selection

Select a track to make it active. Multi-select allows operations on several tracks. Each independent track stores its MIDI channel explicitly. Reordering tracks does not change channel assignments. New independent tracks receive the first unused melodic channel (CH1–CH9, then CH11–CH16); when all are occupied, the assignment wraps to CH1. Linked tracks inherit their parent track’s channel.

### Track settings

Track controls include name, color, volume, mute/solo state, MIDI channel, transpose, waveform, ADSR parameters and a per-track Swing setting. MIDI channel selection is in Track Settings. CH10 switches the track to the GM percussion synthesizer and hides melodic voice controls while retaining their saved values. Changing back to a melodic channel restores those settings. Linked tracks share their source note data.

### Drum tracks

Assign CH10 in Track Settings to use the built-in GM1 percussion synthesizer. Drum notes are one-shot sounds: their playback length is determined by the instrument rather than the MIDI note duration, and releasing a performance key does not cut the sound off. The keyboard displays the GM percussion names for notes 35–81. Notes outside that range remain editable and are preserved in QYM and MIDI files, but they do not produce drum sounds. When loading a MIDI file, the CH10 option determines whether channel 10 is treated as percussion or reassigned to a melodic channel.

### Swing

Swing is adjusted independently for each track from 0% to 100%. Choose the note division beside the Swing knob (1/8, 1/16 or 1/32). The second note in each pair of the selected division is delayed during playback and MIDI export without changing stored note positions or their displayed positions in the piano roll. A value of 0% keeps straight timing; 100% gives a 2:1 triplet feel at the selected division.

### Channel assignment

> CH10 is the percussion channel. All 16 channels can be selected manually, including CH10. Tracks may share a channel; channel-wide Pan and Pitch Bend data is shared by tracks on that channel. Linked tracks always inherit their parent channel.

## MIDI Generation Tools

*Create arpeggios, chord voicings and vocal harmonies from existing MIDI notes*

Open a track's context menu and choose **Arpeggiator...**, **Chord Voicing...** or **Auto Harmony...**. The selected notes are used when the source track contains a note selection; otherwise, the entire source track is analyzed. Generated notes are placed on new independent tracks. Source tracks are not modified, and each generation is one Undo operation.

### Arpeggiator

The Arpeggiator groups notes with nearly simultaneous start times into chord groups and repeats their chord tones using a selected pattern. It includes ascending, descending, alternating, outside-in, inside-out, random, Alberti bass, broken-chord and other patterns. Set the octave range, octave shift, step rate, Gate and Velocity behavior. Optional upper and lower lines use only pitch classes present in the input chord and are placed on separate tracks.

### Chord Voicing

Chord Voicing identifies likely chord names from each group of simultaneous notes and shows alternative candidates for manual correction. Choose a preset such as Close, Open, Spread, Drop 2, Drop 3, Shell, Rootless, Power or Octave. The Custom option accepts a comma-separated list of semitone offsets from the detected chord root, allowing voices to be added, removed, duplicated or moved by octaves. Set the lowest and highest MIDI note limits and enable Smooth Voice Leading to reduce movement between successive chords. Custom arrangements are applied to the current generation and are not stored as reusable presets.

### Auto Harmony

Select a lead track and, preferably, a separate chord-reference track. The key estimator combines the lead pitch-class distribution with recognized chord roots, chord qualities and the ending of the chord progression. You can select a key manually when the automatic candidates are ambiguous.

The chord-reference track is analyzed as a sequence of time-bounded block chords. Chords are grouped from near-simultaneous note onsets; a new chord takes precedence over lingering notes from the previous chord, and gaps are not automatically filled. Ambiguous chord candidates are re-ranked using the selected or estimated key and neighboring chord roots, qualities and shared tones. Review the **Chord Progression Analysis** list and correct uncertain chord labels before generating. The reference is most reliable when each chord is entered as a block of simultaneous notes. A bass line or arpeggiated part alone may not provide enough information for confident chord identification.

Enable upper and/or lower harmony independently. The selected 3rd, 6th, 5th or 4th is a preferred interval, not a forced parallel interval. Candidate notes are evaluated against the active chord, estimated or selected key, strong/weak beat position and the lead melody. Passing tones are allowed where their rhythmic and melodic context supports them. The phrase is optimized as a whole for smooth voice leading, common-tone retention, manageable leaps, voice range and avoidance of parallel perfect fifths/octaves. When both voices are enabled, their spacing and crossing are evaluated together. The default behavior targets pop/vocal harmony rather than strict classical four-part writing.

A sustained lead note is split at reference-chord boundaries so its harmony can be reevaluated when the chord changes. If no chord is recognized at a time position, the generator falls back to scale-based candidates. Without a chord-reference track, the result is only a melody-and-key-based estimate; the actual chord function cannot be verified. Generated harmony notes are placed on separate tracks and remain ordinary editable MIDI notes.

### Preview and Apply

Use **Preview** to audition a short portion using the source track's current synthesized sound. Use **Generate** to create the new tracks. Stop playback and recording before previewing or generating. Generated notes remain ordinary editable MIDI notes and are included in the native QYM project and MIDI export.

## Controller Lane

*Edit note dynamics and channel automation*

### Velocity

Velocity is stored per note. The vertical bar represents the value; the horizontal tail indicates the note duration. In **Individual** mode, drag a bar to change its Velocity. In **Draw** mode, drag across note onsets to paint Velocity values; hold **Shift** to draw a straight interpolation from the stroke start to the current pointer position. A single stroke is one Undo operation.

### Pan / CC10

Pan is a channel-wide MIDI Control Change. Click to add a point, drag to edit, and right-click a point to delete it. A Pan event affects every note sounding on that MIDI channel from that tick onward, not only the note that caused the event to be created.

### Pitch Bend

Pitch Bend uses a 14-bit value from 0 to 16383, with 8192 as the center. It is channel-wide in standard MIDI 1.0. The initial view is ±2 semitones. Use **Ctrl+wheel** for horizontal zoom (synchronized with the piano roll), **Alt+wheel** for independent vertical zoom, and the normal wheel for vertical scrolling. Middle-drag pans both axes; horizontal movement is synchronized with the piano roll. The vertical view scale is continuous and is retained in the native project. These view controls do not change MIDI Pitch Bend Sensitivity or the 14-bit event values. Actual sensitivity remains separate and is exchanged through standard MIDI RPN 0,0 Pitch Bend Sensitivity messages, so imported data retains its musical interpretation in other DAWs.

#### Interpolation

Each Pitch Bend point determines how the segment leading into that point is evaluated.

- **Step** holds the previous value until the destination point. This is the default for newly created points and for points imported from MIDI.
- **Linear** interpolates values in a straight line between points. Select it explicitly from a point's interpolation menu.

Existing project points that explicitly store Linear remain Linear when the project is loaded.

### Resizing and visibility

Use the header control to collapse or reopen the lane. Drag the divider above it to change its height. The lane's default height and startup visibility can be configured in Settings.

# Files & MIDI

## MIDI Import / Export

*Exchange standard MIDI data with other applications*

### Import

Use File → Load MIDI to open a Standard MIDI File. Depending on the import options, tracks can replace the current arrangement or be appended. Tempo can be taken from the MIDI file or retained from the current project. Imported tracks start with Swing set to 0%. MIDI CH10 can be imported as a drum track or reassigned to a melodic channel. MIDI import always creates independent tracks; linked-track relationships are not reconstructed from MIDI metadata.

### Export

Use the File menu to export a standard MIDI file. The export preserves note Velocity and supported channel automation such as Pan and Pitch Bend. Per-track Swing is applied to exported note timing. Editor-only instrument parameters and linked-track relationships require the native QYM project format. QYM preserves and restores linked-track relationships; standard MIDI does not.

> MIDI 1.0 Pan and Pitch Bend are channel-wide. Tracks sharing one MIDI channel therefore share these controller streams.

# Reference

## Keyboard Shortcuts

*Commands currently implemented by the editor*

### Transport

| Key | Command |
| --- | --- |
| `Space` | Play / Stop |
| `Shift+L` | Toggle Loop |
| `REC` button | Start / stop keyboard recording |

### Tools

| Key | Command |
| --- | --- |
| `Shift+1` | Draw |
| `Shift+2` | Select |
| `Shift+3` | Mute |
| `Shift+4` | Delete |

### Keyboard performance

The QWERTY performance keyboard plays notes even when recording is off. Hold a mapped key to sustain a melodic note and release it to stop the note. On CH10, percussion notes are one-shot sounds and continue after key release. Multiple keys can be held to play chords. Press REC to record the performance to the active independent track. Recording starts playback when stopped; press REC again to finish recording and stop playback. The normal transport controls are unavailable while recording. The **Metronome** toolbar button toggles the playback click. Its level is adjusted in Settings → Playback → Metronome Volume and is independent of Master Volume. Recording Count-in remains an independent option in Settings → Playback; it plays a four-beat count-in before recording when the transport is stopped. The count-in is not recorded and does not depend on the playback Metronome toggle. Notes are recorded at the performed timing and are not automatically quantized.

| Physical key row | White keys | Black keys |
| --- | --- | --- |
| Upper | `Q W E R T Y U I O P @ [` | `2 3 5 6 7 9 0 ^ ¥` |
| Lower | `Z X C V B N M , . /` | `S D G H J L ;` |

The lower row starts at C3; the upper row starts at C4. The `O` key is included between `I` and `P` so the upper row covers a continuous octave-plus range through G5. Keyboard notes are mapped by physical key position. Shortcut combinations using Ctrl, Alt, Meta or Shift are not played as notes.

### Editing

| Key | Command |
| --- | --- |
| `Ctrl+C` | Copy |
| `Ctrl+X` | Cut |
| `Ctrl+V` | Paste |
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` | Redo |
| `Ctrl+S` | Save Project |
| `Ctrl+Shift+S` | Save Project As |
| `Ctrl+A` | Select All |
| `Del / Backspace` | Delete Selected |
| `Ctrl+↑/↓` | Transpose ±12 semitones |
| `Shift+↑/↓` | Transpose ±1 semitone |

## Mobile & Touch

*Using the editor on touch-enabled devices*

### Floating editing tools

The floating panel provides Copy, Cut, Paste, Delete and pitch-transposition actions. The small control outside the panel expands or collapses the secondary actions. Its position accounts for the device safe area.

### Controller lane

Use the lane header to collapse or reopen the Controller Lane. Drag the divider to resize it. On touch devices, drag the divider with one finger.

### Track panel

The track panel can be resized from its divider and collapsed with the toolbar button. On narrow screens, use horizontal scrolling in the toolbar to reach additional controls.
