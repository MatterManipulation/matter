# Dictation

Hold Option (Alt off a Mac) in any text field of Matter's window—including a [quark](../glossary.md#quark)'s window or embedded web page—speak, and release to insert text at the caret. Double-tap (or click a message box's mic) to dictate hands-free. Transcription runs locally; no audio leaves the computer.

```mermaid
sequenceDiagram
    participant P as The person
    participant S as The shell
    participant D as Dictation
    participant F as The focused frame
    participant W as Matter's window
    participant E as The engine process
    P->>S: holds Option
    S->>D: start-held
    D->>S: mark the field for take 7
    S->>F: does the focused element take text?
    F-->>S: yes, and it keeps that element
    D->>W: record
    Note over W: microphone, 16 kHz mono
    P->>S: lets go
    S->>D: write
    W->>D: the samples
    D->>E: transcribe
    E-->>D: the text
    D->>S: write it for take 7
    S->>F: insert it, if the same element is focused
```

## Rules

- **Clean desk boundary.** `DictationShell` intercepts keys on Matter's window and `<webview>` guests in `before-input-event` (unforgeable by pages) and decides synchronously without calling the server. Server-side `Dictation` owns takes, the UI card, model download, and the speech engine without importing Electron (`tests/contract-imports.test.ts`).
- **Bound to the starting field, inserted once as typing.** Each take marks the focused element under its take ID; password fields are refused at start (checked at mark time). Final text inserts once via `document.execCommand("insertText")` so undo works—`webContents.insertText` crashes the renderer in cross-origin frames and webviews. If focus moved, the field closed, or a ⌘/Ctrl shortcut fired, nothing writes and the card offers Copy.
- **One bounded fiber per take.** Marking, recording (16 kHz mono via `AudioWorklet`, 5-minute cap `DICTATION_MAX_SECONDS`), arrival (15 s), transcription, and write (5 s) run in one fiber on Matter's clock. Any end (write, Escape, new take, quit) closes the card and stops recording. Previews transcribe only the last 20 s and never write.
- **Verified local model, owned on-demand engine.** The 486 MB model downloads only after confirmation (`src/updates/download.ts`), is hashed once whole, and moves into `<home>/dictation/` only when size and SHA-256 match. The `transcribe-cpp` engine runs as an `ownProcess` child with clock limits (30 s native load, 2 min model load/transcribe, 10 min idle exit). `dictation.json` saves through `HomeFiles` so quit waits for it.

## How it fails

- **Model missing:** Prompts to download 486 MB; asks again on next hold if declined.
- **Download stalls 30 s or checksum mismatches (`DICTATION_DOWNLOAD_FAILED`):** Deletes `.part` and offers **Try again**.
- **Disk full or refusing the file (`DICTATION_MODEL_UNSAVED`):** Deletes `.part`, asks for free disk space and offers **Try again**.
- **Microphone denied or unsupported machine (`DICTATION_UNAVAILABLE`):** Records or downloads nothing; mic denial links to system settings except Linux.
- **Engine crashes or times out:** Fails a waiting take, logs stderr, and spawns fresh next time; failed previews are ignored.
- **Engine won't stop on model removal (`DICTATION_ENGINE_NOT_STOPPED`):** Keeps its process record and leaves the model file on disk.
- **Focus lost before write:** Writes nothing; card offers the text to copy.

## Where it lives

- **Shell keys & field insert:** `src/shell/dictation-shell.ts`, `src/shell/dictation-keys.ts`, `src/shell/dictation-field.ts`
- **Server takes, model & engine:** `src/server/dictation.ts`, `src/server/dictation-take.ts`, `src/server/dictation-model.ts`, `src/server/dictation-engine.ts`
- **Speech engine child & renderer capture:** `src/dictation/engine-process.ts`, `src/renderer/dictation/`
- **Preference store & contracts:** `src/home/dictation.ts`, `src/contract/desk-dictation.ts`, `src/sdk/dictation.ts`
