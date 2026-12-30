//! Attended input translation only. No OS access, network, persistent state or allocation.
//! This object links into the same Node-API module as the platform-specific safety checks.
#![no_std]
#![deny(unsafe_op_in_unsafe_fn)]

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Request {
    op: [u8; 8],
    key: [u16; 10],
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Event {
    // Shared with bridge.h. Code 0 is rejected before OS dispatch.
    action: u32,
    // 1..8 are named keys, 32+ is one printable UTF-16 code unit.
    key: u32,
}

fn name(key: &[u16]) -> Option<u32> {
    const KEYS: [&[u8]; 8] = [
        b"Enter",
        b"Backspace",
        b"Tab",
        b"ArrowLeft",
        b"ArrowRight",
        b"ArrowDown",
        b"ArrowUp",
        b"Delete",
    ];
    if let &[c] = key {
        return match c {
            32..=126 | 160..=0xd7ff | 0xe000..=0xffff => Some(c.into()),
            _ => None,
        };
    }
    KEYS.iter()
        .position(|label| key.iter().copied().eq(label.iter().copied().map(u16::from)))
        .map(|i| i as u32 + 1)
}

fn decode(req: Request) -> Option<Event> {
    if !(0.0..=1.0).contains(&req.x) || !(0.0..=1.0).contains(&req.y) {
        return None;
    }
    let op = req.op.split(|c| *c == 0).next()?;
    let key = req.key.split(|c| *c == 0).next()?;
    if req.op.iter().skip(op.len()).any(|&v| v != 0)
        || req.key.iter().skip(key.len()).any(|&v| v != 0)
    {
        return None;
    }
    let (action, key) = match op {
        b"key" => (7, name(key)?),
        b"scroll" if matches!(key, [43] | [45]) => (6, u32::from(key[0])),
        _ if !key.is_empty() => return None,
        b"move" => (1, 0),
        b"drag" => (2, 0),
        b"down" => (3, 0),
        b"up" => (4, 0),
        b"release" => (5, 0),
        _ => return None,
    };
    Some(Event { action, key })
}

// SAFETY: prefixed, unique symbols. The C ABI takes only fixed-width, by-value data.
#[unsafe(no_mangle)]
pub extern "C" fn b3_input_decode(req: Request) -> Event {
    decode(req).unwrap_or_default()
}

#[unsafe(no_mangle)]
pub extern "C" fn b3_input_pixel(unit: f64, size: i32) -> i32 {
    if size <= 0 || !(0.0..=1.0).contains(&unit) {
        return -1;
    }
    (unit * f64::from(size - 1) + 0.5) as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(op: &str, key: &str) -> Request {
        let mut r = Request {
            op: [0; 8],
            key: [0; 10],
            x: 0.0,
            y: 1.0,
        };
        r.op[..op.len()].copy_from_slice(op.as_bytes());
        for (slot, c) in r.key.iter_mut().zip(key.encode_utf16()) {
            *slot = c
        }
        r
    }
    #[test]
    fn exact_operations() {
        for (i, op) in ["move", "drag", "down", "up", "release", "scroll", "key"]
            .iter()
            .enumerate()
        {
            let key = match *op {
                "scroll" => "+",
                "key" => "A",
                _ => "",
            };
            assert_eq!(b3_input_decode(request(op, key)).action, 1 + i as u32)
        }
        for (op, key) in [
            ("move", "X"),
            ("key", "Ctrl"),
            ("key", "\u{7f}"),
            ("key", "🙂"),
            ("key", "A\0B"),
            ("scroll", ""),
            ("down\0up", ""),
            ("delete", ""),
        ] {
            assert_eq!(b3_input_decode(request(op, key)), Event::default())
        }
    }
    #[test]
    fn names_and_text() {
        for (i, key) in [
            "Enter",
            "Backspace",
            "Tab",
            "ArrowLeft",
            "ArrowRight",
            "ArrowDown",
            "ArrowUp",
            "Delete",
        ]
        .iter()
        .enumerate()
        {
            assert_eq!(b3_input_decode(request("key", key)).key, 1 + i as u32)
        }
        assert_eq!(b3_input_decode(request("key", "š")).key, 'š' as u32);
        for c in 0..=u16::MAX {
            let mut r = request("key", "");
            r.key[0] = c;
            assert_eq!(
                b3_input_decode(r).action == 7,
                char::from_u32(c.into()).is_some_and(|v| !v.is_control())
            )
        }
    }
    #[test]
    fn normalized_coordinates() {
        for x in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.01, 1.001] {
            let mut req = request("move", "");
            req.x = x;
            assert_eq!(b3_input_decode(req), Event::default());
            assert_eq!(b3_input_pixel(x, 100), -1)
        }
        assert_eq!(b3_input_pixel(0., 0), -1);
        assert_eq!(b3_input_pixel(0., 100), 0);
        assert_eq!(b3_input_pixel(0.5, 100), 50);
        assert_eq!(b3_input_pixel(1., 100), 99);
    }
}
