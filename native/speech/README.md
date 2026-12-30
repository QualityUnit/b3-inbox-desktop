# Optional on-device dictation

Run these commands from the desktop repository root with Git, Rust 1.85+ and Node 22+ installed.

```sh
node scripts/tinyasr-setup.mjs
node scripts/tinyasr-smoke.mjs
```

Setup fetches a pinned TinyASR source tree, Cargo dependencies and about 63 MiB of compressed English, Slovak and voice activity models. It verifies source and model digests, builds the worker for the current host and prepares an ignored local runtime. Repeated setup reuses verified files. To supply an existing compressed model cache set `B3_TINYASR_CACHE` to a directory containing `en-es-it-pt.tzf.gz`, `pl-cs-sk.tzf.gz` and `silero_vad.onnx.gz`. Cargo also supports `CARGO_NET_OFFLINE=true` when dependencies are already cached.

Packaging is opt-in. Set `B3_TINYASR=1` for a native desktop package build on the target OS and architecture. The package step copies the verified executable, models and third-party notices to the application resources directory before signing. Keep `runtime/`, `target/` and `vendor/` out of source bundles.

The smoke test checks the package, model integrity, silence, invalid inputs, time limit and paced synthetic transcripts. On macOS it uses the local Samantha and Laura voices and FFmpeg. Elsewhere supply the path to pre-rendered `en.pcm` and `sk.pcm` fixtures matching the two phrases in the smoke script. Voice versions can affect exact transcript matches.

## Process boundary

Launch `bin/b3-speech models en` or `bin/b3-speech models sk` in the runtime directory. The worker accepts only signed little-endian 16-bit mono PCM at 16 kHz, for at most 120 seconds. It never opens a microphone, writes audio or uses a network connection. After a ready event, feed stdin as audio arrives. Close stdin to finalize. Terminate the process to cancel.

Each stdout line is a JSON object. A partial event replaces the complete preview. A final event contains the complete transcript. Discard the result on nonzero exit, malformed output or cancellation. Keep stdout private. The worker verifies model hashes before reporting ready.

An example run with synthetic speech is useful for detecting regressions. Real microphone accuracy and latency depend on the speaker, device and ambient noise.
