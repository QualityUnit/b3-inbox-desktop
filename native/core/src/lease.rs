//! One short-lived input grant per isolated module. Only the main process owns the clock.
#[derive(Default)]
struct Lease {
    active: bool,
    keyboard: bool,
    start: f64,
    pulse: f64,
    last: f64,
    window: f64,
    count: u32,
}

impl Lease {
    fn begin(keyboard: bool, now: f64) -> Self {
        Self {
            active: now.is_finite() && now >= 0.,
            keyboard,
            start: now,
            pulse: now,
            last: now,
            window: now,
            count: 0,
        }
    }
    fn check(&mut self, now: f64, action: u32) -> bool {
        // Expiration is terminal. A late pulse cannot extend or restore access.
        self.active &= now.is_finite()
            && now >= self.last
            && now - self.start < 300_000.
            && now - self.pulse < 3_500.;
        if !self.active {
            return false;
        }
        self.last = now;
        match action {
            0 => (),
            1 => self.pulse = now,
            2 | 3 => {
                if now - self.window >= 1000. {
                    self.window = now;
                    self.count = 0;
                }
                self.count += 1;
                self.active &= self.count <= 120 && (action != 3 || self.keyboard);
            }
            _ => self.active = false,
        }
        self.active
    }
}
use std::cell::RefCell;
thread_local! { static STATE:RefCell<Option<Lease>>=const{RefCell::new(None)}; }

#[unsafe(no_mangle)]
pub extern "C" fn lease_begin(keyboard: u32, now: f64) -> bool {
    STATE.with_borrow_mut(|s| {
        if s.is_some() || keyboard > 1 {
            return false;
        }
        let lease = Lease::begin(keyboard == 1, now);
        let ok = lease.active;
        *s = Some(lease);
        ok
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn lease_check(now: f64, action: u32) -> bool {
    STATE.with_borrow_mut(|s| s.as_mut().is_some_and(|l| l.check(now, action)))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cannot_restore() {
        let mut l = Lease::begin(false, 0.);
        assert!(l.check(1., 2));
        assert!(!l.check(2., 3));
        assert!(!l.check(3., 1));
        for time in [3500., -1., f64::NAN, f64::INFINITY] {
            let mut l = Lease::begin(true, 0.);
            assert!(!l.check(time, 1));
            assert!(!l.check(2., 2));
        }
    }
    #[test]
    fn deadline_and_rate() {
        let mut l = Lease::begin(true, 0.);
        for t in (0..300_000).step_by(1000) {
            assert!(l.check(t as f64, 1))
        }
        assert!(!l.check(300_000., 1));
        let mut l = Lease::begin(true, 0.);
        for _ in 0..120 {
            assert!(l.check(1., 3))
        }
        assert!(!l.check(2., 2));
        assert!(!l.check(1001., 2));
    }
}
