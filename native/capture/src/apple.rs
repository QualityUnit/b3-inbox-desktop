use super::Gate;
use std::sync::{Arc, OnceLock};
use std::{
    ffi::c_void,
    ptr,
    sync::atomic::{AtomicUsize, Ordering},
    time::Instant,
};

type Buffer = *mut c_void;
#[repr(C)]
#[derive(Clone, Copy)]
struct Time {
    value: i64,
    scale: i32,
    flags: u32,
    epoch: i64,
}
impl Time {
    fn frame(value: i64) -> Self {
        Self {
            value,
            scale: 15,
            flags: 1,
            epoch: 0,
        }
    }
}
unsafe extern "C" {
    fn create_hardware(
        data: Buffer,
        cb: unsafe extern "C" fn(Buffer, Buffer, i32, u32, Buffer),
    ) -> Buffer;
    fn synthetic_pixel(frame: u32) -> Buffer;
    fn run_picker(
        state: Buffer,
        frame: unsafe extern "C" fn(Buffer, Buffer) -> bool,
        stop: unsafe extern "C" fn(Buffer),
    );
    fn VTCompressionSessionEncodeFrame(
        session: Buffer,
        buffer: Buffer,
        pts: Time,
        duration: Time,
        options: Buffer,
        source: Buffer,
        flags: *mut u32,
    ) -> i32;
    fn VTCompressionSessionCompleteFrames(session: Buffer, until: Time) -> i32;
    fn VTCompressionSessionInvalidate(session: Buffer);
    fn CMSampleBufferGetTotalSampleSize(sample: Buffer) -> usize;
    fn CMSampleBufferDataIsReady(sample: Buffer) -> u8;
    fn CFRelease(obj: Buffer);
}
#[derive(Default)]
struct Timer {
    start: OnceLock<Instant>,
    micros: AtomicUsize,
}
#[derive(Default)]
struct Counts {
    timers: Vec<Timer>,
    frames: AtomicUsize,
    bytes: AtomicUsize,
    failures: AtomicUsize,
}
// VideoToolbox calls from its own threads. No encoded data or source samples escape.
unsafe extern "C" fn compressed(
    data: Buffer,
    source: Buffer,
    status: i32,
    flags: u32,
    sample: Buffer,
) {
    let counts = unsafe { &*(data as *const Counts) };
    // Real-time rate control may deliberately drop a frame. Never queue a retry.
    const FRAME_DROPPED: u32 = 1 << 1;
    if status == 0 && flags & FRAME_DROPPED != 0 {
        return;
    }
    if status != 0 || sample.is_null() || unsafe { CMSampleBufferDataIsReady(sample) } == 0 {
        eprintln!("Encoder callback status {status}, flags {flags}");
        counts.failures.fetch_add(1, Ordering::Relaxed);
        return;
    }
    // source is the corresponding immutable timer slot, retained until invalidation.
    let timer = unsafe { &*(source as *const Timer) };
    if let Some(start) = timer.start.get() {
        timer
            .micros
            .store(start.elapsed().as_micros() as usize, Ordering::Release);
    }
    counts.bytes.fetch_add(
        unsafe { CMSampleBufferGetTotalSampleSize(sample) },
        Ordering::Relaxed,
    );
    counts.frames.fetch_add(1, Ordering::Relaxed);
}
struct Encoder {
    session: Buffer,
    counts: Arc<Counts>,
    index: i64,
}
impl Encoder {
    fn new() -> Result<Self, &'static str> {
        let counts = Arc::new(Counts {
            timers: (0..150).map(|_| Timer::default()).collect(),
            ..Counts::default()
        });
        let session =
            unsafe { create_hardware(ptr::from_ref(&*counts).cast_mut().cast(), compressed) };
        if session.is_null() {
            return Err("Hardware H.264 unavailable or configuration rejected.");
        }
        Ok(Self {
            session,
            counts,
            index: 0,
        })
    }
    fn submit(&mut self, buffer: Buffer) -> bool {
        if buffer.is_null() || self.counts.failures.load(Ordering::Relaxed) > 0 {
            return false;
        }
        let Some(slot) = self.counts.timers.get(self.index as usize) else {
            return false;
        };
        if slot.start.set(Instant::now()).is_err() {
            return false;
        }
        let mut flags = 0;
        let result = unsafe {
            VTCompressionSessionEncodeFrame(
                self.session,
                buffer,
                Time::frame(self.index),
                Time::frame(1),
                ptr::null_mut(),
                ptr::from_ref(slot).cast_mut().cast(),
                &mut flags,
            )
        };
        self.index += 1;
        if result != 0 {
            eprintln!("Encoder status {result}, flags {flags}");
            return false;
        }
        true
    }
    fn drain(&self) -> Result<(), &'static str> {
        // Invalid CMTime completes every pending frame.
        if unsafe {
            VTCompressionSessionCompleteFrames(
                self.session,
                Time {
                    value: 0,
                    scale: 0,
                    flags: 0,
                    epoch: 0,
                },
            )
        } != 0
        {
            return Err("Drain failed.");
        }
        let frames = self.counts.frames.load(Ordering::Relaxed);
        let bytes = self.counts.bytes.load(Ordering::Relaxed);
        println!(
            "Hardware H.264, 1280x720, {frames}/{} frames, {bytes} bytes discarded",
            self.index
        );
        let mut times: Vec<_> = self
            .counts
            .timers
            .iter()
            .map(|t| t.micros.load(Ordering::Acquire))
            .filter(|n| *n > 0)
            .collect();
        times.sort_unstable();
        if !times.is_empty() {
            println!(
                "Encode callback latency, median {} µs, p95 {} µs",
                times[times.len() / 2],
                times[(times.len() * 95).div_ceil(100) - 1]
            );
        }
        if frames > self.index as usize
            || frames * 10 < self.index as usize * 9
            || frames == 0
            || bytes == 0
            || self.counts.failures.load(Ordering::Relaxed) != 0
        {
            return Err("Unexpected output from encoder.");
        }
        Ok(())
    }
}
impl Drop for Encoder {
    fn drop(&mut self) {
        // Synchronously terminate callbacks before freeing their stable counts allocation.
        unsafe {
            VTCompressionSessionInvalidate(self.session);
            CFRelease(self.session)
        }
    }
}
pub fn synthetic() -> Result<(), &'static str> {
    let mut encoder = Encoder::new()?;
    let then = Instant::now();
    for i in 0..60 {
        std::thread::sleep(
            std::time::Duration::from_secs_f64(i as f64 / 15.).saturating_sub(then.elapsed()),
        );
        let buffer = unsafe { synthetic_pixel(i) };
        if buffer.is_null() {
            return Err("Pixel buffer unavailable.");
        }
        let accepted = encoder.submit(buffer);
        unsafe { CFRelease(buffer) }
        if !accepted {
            return Err("Frame rejected.");
        }
    }
    encoder.drain()?;
    println!(
        "Paced synthetic batch including pixel generation took {} ms",
        then.elapsed().as_millis()
    );
    Ok(())
}

struct Local {
    encoder: Encoder,
    gate: Gate,
    start: Instant,
}
unsafe extern "C" fn frame(state: Buffer, buffer: Buffer) -> bool {
    // The bridge serializes awake, picker-selected video samples on the main queue.
    let local = unsafe { &mut *state.cast::<Local>() };
    let now = local.start.elapsed();
    if local.gate.accept(now) {
        local.encoder.submit(buffer)
    } else {
        local.gate.end.is_some()
    }
}
unsafe extern "C" fn stop(state: Buffer) {
    let local = unsafe { &mut *state.cast::<Local>() };
    local.gate.stop();
}
pub fn picker() -> Result<(), &'static str> {
    let mut local = Local {
        encoder: Encoder::new()?,
        gate: Gate::default(),
        start: Instant::now(),
    };
    unsafe { run_picker(ptr::from_mut(&mut local).cast(), frame, stop) }
    if local.encoder.index == 0 {
        return Ok(());
    }
    local.encoder.drain()
}
#[unsafe(no_mangle)]
unsafe extern "C" fn picker_selected(state: Buffer) {
    let local = unsafe { &mut *state.cast::<Local>() };
    local.gate = Gate::open(local.start.elapsed());
}
