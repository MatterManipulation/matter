# Dictation

Hold Option (Alt off a Mac) in any text field of Matter's window, speak, and let go: what was said is written at the caret, as if typed. A double-tap listens hands-free until the next tap. The speech model runs on this computer, and nothing said leaves it.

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

Dictation decides everything but the key and the field. The window only records, and the field only takes the text.

## Rules

- **Dictation is two halves that pass each other data**, as entries of the desk's table (`DESK.calls.dictation`, `DESK.events.dictation`, `src/contract/desk.ts`; their values in `src/contract/desk-dictation.ts`). The shell's half (`DictationShell`, `dictation-shell.ts`) reads keys on Matter's window and each page's `<webview>` in `before-input-event`, which a page can't fake, and answers them in Electron's turn from what it holds, never by asking the server. The server's half (`Dictation`, `dictation.ts`) owns the takes, the card, the model and the speech, and reaches no Electron (`tests/contract-imports.test.ts`).
- **The shell writes only into the field it marked for that take, once.** A take is named by its id on both sides; the shell keeps the field of the latest take until it is written or the next take marks one.
- **A take is one fiber** (`src/server/dictation-take.ts`): marking the field, listening, the recording's arrival (15 s, `ARRIVE_MS`), the transcription and the write (5 s, `WRITE_MS`), each bound on the Clock. However it ends (written, Escape, a new take, Matter quitting), its card goes, which stops the window recording.
- **The key's setting is written in its file's lane** (`dictation.json`, `HomeFiles`): Matter's quit waits for a save that has begun.
- **It writes only where it started.** At write, the same frame and element must still have focus, or nothing is written and the words are offered to copy (`dictation-field.ts`).
- **A field that is a password as the take starts gets no text**, and a short note says so. **As built, not decided:** the field's kind is read only then (`markField`), so a field made a password during the take still gets the words.
- **The text goes in as typing**, so the field's own undo takes it back (`writeField`).
- **A take is 5 minutes at most** (`DICTATION_MAX_SECONDS`, `src/sdk/dictation.ts`). At 5 minutes it writes what it heard.
- **The model is put in place only once its size and SHA-256 match** (`dictation-model.ts`).

## Why it is shaped this way

- **One key, in every field of Matter.** Holding a key dictates in any of Matter's text boxes, a [quark](../glossary.md#quark)'s window, an editor or a page, and nowhere outside Matter's window. Cost: an editor that draws its own text, such as a canvas, gets nothing ([decision](../decisions.md#one-key-dictates-in-every-text-field-of-matters-window)).
- **Any other key writes.** A bumped key never loses minutes of hands-free speech. A ⌘ or Ctrl shortcut, or Matter losing focus, offers them to copy instead, since a shortcut such as ⌘A may have changed the field. Cost: Escape is the only key that throws a take away ([decision](../decisions.md#any-other-key-ends-a-take-and-writes-what-was-heard)).
- **The final text, once.** The field gets the text once, as one edit. Turned down: typing into the field live. Cost: the person reads the words on the card until they let go ([decision](../decisions.md#dictation-writes-the-final-text-once-as-one-edit)).
- **Ask before downloading.** The model is 486 MB, so the first hold asks. Turned down: downloading it unasked. Cost: the first hold doesn't dictate ([decision](../decisions.md#the-speech-model-downloads-only-when-the-person-agrees)).

## How it fails

| What goes wrong | What the person sees | What Matter does |
| --- | --- | --- |
| No speech model yet | "Dictation needs a speech model", 486 MB, with **Not now** and **Download** | Asks again on the next hold after Not now. |
| The download stalls 30 s or fails its check | Why, with **Try again** | Removes the part (`DICTATION_DOWNLOAD_FAILED`). |
| The microphone is refused | That Matter can't use the microphone, and a button to the system's settings, except on Linux | Records nothing. |
| Nothing was heard | "Heard nothing", for a moment | Writes nothing. |
| The machine has no engine, such as Windows on Arm | "Dictation doesn't work on this computer." | Downloads nothing (`DICTATION_UNAVAILABLE`). |
| The engine crashes | Why, on the card, if the take waited on it | Fails a take waiting on its load or final transcription, and keeps its last output in Matter's log. The next call starts another. |

The model offer hangs from the message box’s mic when that box has the caret. A take still marks the field it writes into (`useAnchor`, `DictationLayer.tsx`).

## Reference

<details>
<summary><b>The key and the mic</b></summary>

- Settings → Dictation picks either Option, the left one, the right one, or Off (`<home>/dictation.json`, `src/home/dictation.ts`). A missing file is either. Off is all of dictation.
- Option with another key in its first 200 ms (`HOLD_MS`) is a shortcut and never listens.
- Off a Mac, an Alt release that ended a take is kept from the page, so the hidden menu bar doesn't open.
- A mouse press while the key is held never starts a take. During a held take it ends it, with the words kept to copy.
- Escape throws a take away. So do removing the model and Matter quitting.
- A field the take left, moved or closed gets nothing, and the card offers the words to copy.
- The text goes in with `document.execCommand("insertText")`. `webContents.insertText` is never used: it crashes the window's renderer when focus is in a cross-origin frame or a webview.
- Keys go through a pure key machine (`dictation-keys.ts`).
- A mic on the right of every message box starts the same take hands-free through the conversation host (`ConversationHost.dictation`, `matter.dictation.toggle`), so every rule of a take holds.

</details>

<details>
<summary><b>The card and the mark</b></summary>

The window draws the card main publishes (`matter.dictation`, `DictationState` in `src/sdk/dictation.ts`) at the focused field. While a take listens, Matter's mark becomes a star whose flares follow the voice's level (`src/renderer/nucleus-streams.ts`). The card's words so far are what the engine makes of the last 20 s (`DICTATION_PREVIEW_SECONDS`), which the window sends (`matter.dictation.preview`) and main reads one at a time and never writes.

</details>

<details>
<summary><b>Recording</b></summary>

The window records with `getUserMedia` on Matter's own page and resamples to 16 kHz mono (`DICTATION_SAMPLE_RATE`) in an `AudioWorklet`, off the page's thread (`src/renderer/dictation/`). On stop it hands the samples to main (`matter.dictation.recorded`), at most 5 minutes of them. Samples for any other take are dropped.

</details>

<details>
<summary><b>The engine</b></summary>

`src/server/dictation-engine.ts` starts `src/dictation/engine-process.ts`, a process Matter owns and ends with it, when needed, including capability checks before a model download. It runs on Electron’s binary in a recorded process group. The engine loads transcribe.cpp through the machine’s `transcribe-cpp` native binding. Its prebuilt library for the machine is installed per machine, as esbuild's is.

| Limit | Value | Constant |
| --- | --- | --- |
| Ends without a take | 10 minutes | `IDLE_MS` |
| Loading the native library | 30 s | `NATIVE_MS` |
| Loading the model | 2 minutes | `LOAD_MS` |
| One transcription | 2 minutes | `TRANSCRIBE_MS` |

A warm engine is a scope the service holds: closing it ends the process's group (`ownProcess`), and its record goes once that is verified. Each limit above is on the Clock; one passed ends the engine as stuck. A process that ends unasked fails what waited on it, and the next call starts another. Every end goes one way: the engine's `ended` is settled once, with why, and its watcher takes it out of use and closes it. Quitting and removing the model wait for each engine still ending. One that can't be verified gone keeps its record and fails every later stop, so the model it may hold isn't removed: Settings → Dictation says "The speech engine couldn't be stopped, so the model wasn't removed." (`DICTATION_ENGINE_NOT_STOPPED`). A failed preview is ignored and the take listens on (`preview`).

</details>

<details>
<summary><b>The speech model</b></summary>

Moondream's `parakeet-ultra` (NVIDIA Parakeet TDT 0.6B v3 post-trained, CC-BY-4.0, 25 languages), as transcribe.cpp's authors convert it. It is downloaded from one pinned commit of its Hugging Face repository to a `.part` file, hashed as it goes, and renamed into `<home>/dictation/` only when its size and SHA-256 match (`dictation-model.ts`). A stall of 30 s on the Clock (`STALL_MS`), a cancel (an interruption) or a mismatch removes the part. A cancel isn't a failure: the card offers **Download** again. Present means the file is there at its size. Settings → Dictation can remove it.

</details>
