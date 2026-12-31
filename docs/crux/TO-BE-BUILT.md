# To be built

Ideas that are agreed but parked. Nothing here is started. Take an item out when it ships.

## Offline dictation (parked 2026-12-31, not urgent)

**Goal:** speak an answer and have Crux type it, without depending on a hosted service. The free Gemini key hit
its daily limit (20 requests) and "high demand" errors, so it can't be the only route.

**Today:** `components/dictation.tsx` with `app/api/stt/{token,openai}/route.ts` supports Deepgram and OpenAI only,
chosen by `dictationProvider` in `src/core/settings.ts`. Both need a key.

**Options looked at**

| Model | Size | Checked here | Notes |
|---|---|---|---|
| Whisper base.en (int8) | 141 MB | 29 s of audio in 6-9 s, 337 MB of memory | misheard "kilonewtons" and "Kirchhoff" |
| Whisper small.en (int8) | 464 MB | 29 s of audio in 20-26 s, 713 MB of memory | misheard "kilonewtons" |
| NVIDIA Parakeet TDT 0.6B v2 (int8) | about 630 MB | not tested | CC BY 4.0, credit NVIDIA; runs through sherpa-onnx, which has a Node package and custom word lists |
| Moonshine | small | not tested | MIT for the English models; made for small devices |

The Whisper tests used a computer voice on a Ryzen 5 PRO 3500U. No real student voice has been tested.
Published errors on Kenyan English (https://arxiv.org/html/2511.14255v1): Whisper large-v3 16.7%, Parakeet v2 21.8%.
The owner remembers another open-source model as good as Whisper; its name is still to be found.

**First steps**
1. Record one minute of a student explaining a problem, and compare the models on that recording.
2. Download the model on first use, with its size shown. Do not put it in the installer.
3. Give the model a list of engineering words, and always let the student edit the text before sending.
4. Load the model only while dictating, so low-resource mode stays low.
