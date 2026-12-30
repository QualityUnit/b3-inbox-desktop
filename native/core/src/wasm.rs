// Each account uses a separate module instance. JS can only call fixed numeric functions.
use super::{Index, assign};
use std::cell::RefCell;
thread_local! {
    static INDEX:RefCell<Index>=RefCell::new(Index::default());
    static DATA:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};
}
#[unsafe(no_mangle)]
pub extern "C" fn buffer(size: usize) -> *mut f64 {
    assert!(size <= 8_000_000);
    DATA.with_borrow_mut(|v| {
        v.resize(size, 0.);
        v.as_mut_ptr()
    })
}
fn features(v: &[f64]) -> impl Iterator<Item = (usize, f64)> + '_ {
    v.chunks_exact(2).map(|p| (p[0] as usize, p[1]))
}
#[unsafe(no_mangle)]
pub extern "C" fn add() {
    DATA.with_borrow(|v| INDEX.with_borrow_mut(|i| i.add(features(v))))
}
#[unsafe(no_mangle)]
pub extern "C" fn finish() {
    INDEX.with_borrow_mut(Index::finish)
}
#[unsafe(no_mangle)]
pub extern "C" fn nearest() -> usize {
    DATA.with_borrow_mut(|v| {
        let hits = INDEX.with_borrow(|i| i.nearest(features(v)));
        v.clear();
        for (id, score) in hits {
            v.extend([id as f64, score])
        }
        v.len()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn cluster(width: usize) -> usize {
    DATA.with_borrow_mut(|v| {
        let ids = assign(v, width);
        v.clear();
        v.extend(ids.into_iter().map(|x| x as f64));
        v.len()
    })
}
