//! Test only. The encoder has no output sink apart from aggregate counters.
#[cfg(target_os = "macos")]
mod apple;

#[derive(Default)]
struct Gate {
    end: Option<std::time::Duration>,
    next: std::time::Duration,
    count: u32,
}
impl Gate {
    fn open(now: std::time::Duration) -> Self {
        Self {
            end: Some(now + std::time::Duration::from_secs(10)),
            next: now,
            count: 0,
        }
    }
    fn accept(&mut self, now: std::time::Duration) -> bool {
        if self.end.is_none_or(|deadline| now >= deadline) || self.count >= 150 {
            self.end = None;
            return false;
        }
        if now < self.next {
            return false;
        }
        self.next = now + std::time::Duration::from_nanos(1_000_000_000 / 15);
        self.count += 1;
        true
    }
    fn stop(&mut self) {
        self.end = None
    }
}
#[cfg(target_os = "macos")]
fn main() -> Result<(), &'static str> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.is_empty() {
        return apple::synthetic();
    }
    if args.len() == 1 && args[0] == "--window-picker" {
        return apple::picker();
    }
    Err("Run without arguments for synthetic video or --window-picker for an attended local test.")
}
#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("Requires macOS 14 or newer.");
    std::process::exit(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration as D;
    #[test]
    fn closed_without_consent_or_after_revocation() {
        assert!(!Gate::default().accept(D::ZERO));
        let mut gate = Gate::open(D::ZERO);
        assert!(gate.accept(D::ZERO));
        gate.stop();
        assert!(!gate.accept(D::from_secs(1)));
    }
    #[test]
    fn bounded() {
        let mut gate = Gate::open(D::ZERO);
        assert!(gate.accept(D::ZERO));
        assert!(!gate.accept(D::from_millis(32)));
        assert!(gate.accept(D::from_millis(67)));
        assert!(!gate.accept(D::from_secs(10)));
        assert!(!gate.accept(D::from_secs(5)));
    }
}
