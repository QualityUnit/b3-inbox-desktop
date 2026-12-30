// One short-lived worker per dictation. No microphone, network or audio files.
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
};
use tinyasr::{Event, Files, Models, Session, Word};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_BYTES: usize = 120 * 16_000 * 2;

fn verified_file(dir: &Path, spec: &Value) -> Result<Vec<u8>> {
    let path = dir.join(spec["name"].as_str().ok_or("model")?);
    let len = spec["bytes"].as_u64().ok_or("length")?;
    if !path.symlink_metadata()?.is_file() {
        return Err("file".into());
    }
    let file = File::open(path)?;
    if file.metadata()?.len() != len {
        return Err("length".into());
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.take(len + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != len
        || format!("{:x}", Sha256::digest(&bytes)) != spec["sha256"].as_str().ok_or("hash")?
    {
        return Err("integrity".into());
    }
    Ok(bytes)
}

fn append(text: &mut String, words: Vec<Word>) {
    for word in words {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
}

#[derive(Default)]
struct Transcript {
    committed: String,
    preview: String,
}
impl Transcript {
    fn push(&mut self, events: Vec<Event>) -> Option<&str> {
        let mut next = None;
        for event in events {
            match event {
                Event::Commit(words) => append(&mut self.committed, words),
                Event::Replace(words) => {
                    self.committed.clear();
                    append(&mut self.committed, words);
                }
                Event::Partial { open, tail } => {
                    let mut view = self.committed.clone();
                    append(&mut view, open);
                    append(&mut view, tail);
                    next = Some(view);
                    continue;
                }
                Event::Eou { .. } => continue,
            }
            next = Some(self.committed.clone());
        }
        let next = next?;
        if next == self.preview {
            return None;
        }
        self.preview = next;
        Some(&self.preview)
    }
}

fn send(out: &mut impl Write, value: Value) -> Result<()> {
    serde_json::to_writer(&mut *out, &value)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

fn run() -> Result<()> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.len() != 2 {
        return Err("arguments".into());
    }
    let dir = Path::new(&args[0]);
    let lang = args[1].to_str().ok_or("language")?;
    if !matches!(lang, "en" | "sk") || !dir.symlink_metadata()?.is_dir() {
        return Err("options".into());
    }
    let specs: Value = serde_json::from_str(include_str!("../models.json"))?;
    let asr = verified_file(dir, &specs[lang])?;
    let vad = verified_file(dir, &specs["vad"])?;
    let mut models = Models::load(Files {
        asr: &asr,
        vad: &vad,
    })?;
    drop((asr, vad));
    models.set_threads(2);
    let mut session = Session::new(&models, lang, Default::default())?;
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    send(&mut out, json!({"type":"ready"}))?;
    let mut transcript = Transcript::default();
    let mut buf = [0u8; 640];
    let mut pcm = [0f32; 320];
    let mut total = 0;
    loop {
        let mut n = 0;
        while n < buf.len() {
            let count = input.read(&mut buf[n..])?;
            if count == 0 {
                break;
            }
            n += count;
        }
        total += n;
        if total > MAX_BYTES || n % 2 != 0 {
            return Err("audio".into());
        }
        if n == 0 {
            transcript.push(session.finish());
            return send(
                &mut out,
                json!({"type":"final","text":transcript.committed}),
            );
        }
        for (sample, raw) in pcm.iter_mut().zip(buf[..n].chunks_exact(2)) {
            *sample = i16::from_le_bytes([raw[0], raw[1]]) as f32 / 32768.;
        }
        if let Some(text) = transcript.push(session.push(&pcm[..n / 2])) {
            send(&mut out, json!({"type":"partial","text":text}))?;
        }
    }
}

fn main() {
    std::panic::set_hook(Box::new(|_| eprintln!("Speech recognition failed.")));
    if run().is_err() {
        eprintln!("Speech recognition unavailable.");
        std::process::exit(1);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn word(s: &str) -> Word {
        Word {
            text: s.into(),
            start: 0.,
            end: 0.,
            join: false,
        }
    }
    #[test]
    fn correction_replaces_only_the_uncommitted_suffix() {
        let mut t = Transcript::default();
        assert_eq!(
            t.push(vec![
                Event::Commit(vec![word("First.")]),
                Event::Partial {
                    open: vec![word("Send")],
                    tail: vec![word("it")]
                }
            ]),
            Some("First. Send it")
        );
        assert_eq!(
            t.push(vec![Event::Partial {
                open: vec![],
                tail: vec![word("Next.")]
            }]),
            Some("First. Next.")
        );
        assert_eq!(t.push(vec![Event::Commit(vec![word("Next.")])]), None);
        assert_eq!(t.committed, "First. Next.");
        assert_eq!(
            t.push(vec![Event::Replace(vec![word("Corrected.")])]),
            Some("Corrected.")
        );
    }
    #[test]
    fn escaped_text_fits_one_frame() {
        let mut buffer = vec![];
        send(&mut buffer, json!({"type":"final","text":"Áno.\n\"Test\""})).unwrap();
        assert_eq!(buffer.iter().filter(|&&b| b == 10).count(), 1);
    }
}
