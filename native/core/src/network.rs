//! Per-sender screen video ceilings. WebRTC still controls the actual encoder rate.
//! Inputs are rounded local statistics only. No transport identifiers or media.
#[cfg(any(test, target_arch = "wasm32"))]
#[derive(Default)]
struct Budget {
    kbps: u32,
    healthy: u8,
}

#[cfg(any(test, target_arch = "wasm32"))]
impl Budget {
    fn update(&mut self, cap: u32, available: u32, rtt_ms: u32, loss_permille: u32) -> (u32, u32) {
        let cap = cap.clamp(1, 2400);
        let floor = cap.min(24);
        let old = if self.kbps == 0 {
            cap
        } else {
            self.kbps.min(cap)
        };
        // Reserve headroom for audio, control packets and protocol overhead.
        // u32::MAX signals no bandwidth estimate. A reported zero is congestion.
        let target = (available.min(10000) * 85 / 100)
            .saturating_sub(96)
            .clamp(floor, cap);
        let severe = loss_permille >= 80;
        let stressed = loss_permille >= 30;
        // A stable long-haul RTT alone must not compound into an unusable stream.
        let target = target.min(match rtt_ms {
            650.. => 600,
            350.. => 1200,
            _ => cap,
        });
        self.kbps = if stressed || target < old {
            self.healthy = 0;
            let ceiling = if severe {
                old / 2
            } else if stressed {
                old * 4 / 5
            } else {
                old
            };
            target.min(ceiling).max(floor)
        } else if loss_permille < 15 && target > old {
            self.healthy += 1;
            if self.healthy >= 3 {
                self.healthy = 0;
                target.min(old + (old / 4).max(16))
            } else {
                old
            }
        } else {
            self.healthy = 0;
            old
        };
        let fps = match self.kbps {
            0..=79 => 2,
            80..=199 => 3,
            200..=399 => 5,
            400..=749 => 8,
            750..=1399 => 12,
            _ => 18,
        };
        (self.kbps, fps)
    }
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn video_budget(cap: u32, available: u32, rtt_ms: u32, loss_permille: u32) -> u32 {
    // The dedicated screen sender worker owns one isolated instance for its lifetime.
    thread_local! { static STATE: std::cell::RefCell<Budget> = std::cell::RefCell::new(Budget::default()); }
    let (kbps, fps) = STATE.with_borrow_mut(|b| b.update(cap, available, rtt_ms, loss_permille));
    kbps * 100 + fps
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn immediate_backoff_gradual_recovery() {
        let mut b = Budget::default();
        assert_eq!(b.update(2400, 5000, 50, 0), (2400, 18));
        assert_eq!(b.update(2400, 5000, 70, 90), (1200, 12));
        for _ in 0..10 {
            assert_eq!(b.update(2400, 5000, 720, 5), (600, 8));
        }
        assert_eq!(b.update(2400, 300, 75, 0), (159, 3));
        for _ in 0..2 {
            assert_eq!(b.update(2400, 5000, 50, 0), (159, 3));
        }
        assert_eq!(b.update(2400, 5000, 50, 0), (198, 3));
    }
    #[test]
    fn cap_and_saver_bound_every_result() {
        for cap in [10, 100, 300, 800, 2400] {
            let mut b = Budget::default();
            for rate in [u32::MAX, 0, 50, 100, 150, 500, 700, 4000, 4000, 4000] {
                let (kbps, fps) = b.update(cap, rate, 0, 0);
                assert!((cap.min(24)..=cap).contains(&kbps));
                assert!(fps <= if cap <= 300 { 5 } else { 18 });
            }
        }
    }
}
