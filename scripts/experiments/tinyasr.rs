// Stream signed 16-bit little-endian mono PCM at 16 kHz on stdin.
// Build against tinyasr c2e03f26442ab2e4b9e14c3919a85eede2f86d84.
// Usage: tinyasr MODEL.tzf silero_vad.onnx LANGUAGE [--pace] < audio.pcm
use std::{
    io::{self, Read},
    time::{Duration, Instant},
};
use tinyasr::{Event, Files, Models, Session, Word};

fn append(text: &mut String, words: Vec<Word>) {
    for word in words {
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if !(args.len() == 3 || args.len() == 4 && args[3] == "--pace") {
        return Err("Expected model, VAD, language and optional --pace".into());
    }
    let start = Instant::now();
    let asr = std::fs::read(&args[0])?;
    let vad = std::fs::read(&args[1])?;
    let models = Models::load(Files {
        asr: &asr,
        vad: &vad,
    })?;
    let mut session = Session::new(&models, &args[2], Default::default())?;
    eprintln!("Loaded in {} ms", start.elapsed().as_millis());
    let mut input = io::stdin().lock();
    let mut buf = [0u8; 640];
    let mut committed = String::new();
    let mut shown = String::new();
    let mut samples = 0u64;
    let mut work = Duration::ZERO;
    let clock = Instant::now();
    loop {
        let mut n = 0;
        while n < buf.len() {
            let size = input.read(&mut buf[n..])?;
            if size == 0 {
                break;
            }
            n += size;
        }
        if n % 2 != 0 {
            return Err("Truncated PCM sample".into());
        }
        let pcm: Vec<_> = buf[..n]
            .chunks_exact(2)
            .map(|p| i16::from_le_bytes([p[0], p[1]]) as f32 / 32768.)
            .collect();
        samples += pcm.len() as u64;
        if args.len() == 4 {
            std::thread::sleep(
                Duration::from_micros(samples * 1000000 / 16000).saturating_sub(clock.elapsed()),
            );
        }
        let step = Instant::now();
        let events = if n == 0 {
            session.finish()
        } else {
            session.push(&pcm)
        };
        work += step.elapsed();
        for event in events {
            let mut view = committed.clone();
            match event {
                Event::Commit(words) => {
                    append(&mut committed, words);
                    view = committed.clone();
                }
                Event::Replace(words) => {
                    committed.clear();
                    append(&mut committed, words);
                    view = committed.clone();
                }
                Event::Partial { open, tail } => {
                    append(&mut view, open);
                    append(&mut view, tail);
                }
                Event::Eou { .. } => continue,
            }
            if view != shown {
                println!("{} ms\t{}", clock.elapsed().as_millis(), view);
                shown = view;
            }
        }
        if n == 0 {
            eprintln!(
                "Audio {} ms, inference {} ms, finish {} ms",
                samples / 16,
                work.as_millis(),
                step.elapsed().as_millis()
            );
            println!("Final\t{committed}");
            break;
        }
    }
    Ok(())
}
