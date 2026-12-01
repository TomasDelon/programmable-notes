//! Editor-owned clipping geometry; coordinates never supply a native window ID.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Clip {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub offset_x: i32,
    pub offset_y: i32,
    pub full_width: u32,
    pub full_height: u32,
}
/// CSS origin/size, effective visible edges, viewport size. Scale/zoom are checked
/// by the native caller. Round visible edges inwards; never cover adjacent prose.
pub fn clip(rect: [f64; 10], allocation: (i32, i32)) -> Option<Clip> {
    let [x, y, width, height, left, top, right, bottom, vw, vh] = rect;
    if rect.iter().any(|value| !value.is_finite())
        || allocation.0 <= 0
        || allocation.1 <= 0
        || (vw - f64::from(allocation.0)).abs() > 1.0
        || (vh - f64::from(allocation.1)).abs() > 1.0
        || width < 1.0
        || height < 1.0
        || width > 16384.0
        || height > 16384.0
        || x.abs() > 32768.0
        || y.abs() > 32768.0
        || left < 0.0
        || top < 0.0
        || right > vw
        || bottom > vh
        || left < x
        || top < y
        || right > x + width
        || bottom > y + height
        || left >= right
        || top >= bottom
    {
        return None;
    }
    let cx = left.ceil() as i32;
    let cy = top.ceil() as i32;
    let cw = right.floor() as i32 - cx;
    let ch = bottom.floor() as i32 - cy;
    if cw < 1 || ch < 1 {
        return None;
    }
    Some(Clip {
        x: cx,
        y: cy,
        width: cw,
        height: ch,
        offset_x: cx - x.floor() as i32,
        offset_y: cy - y.floor() as i32,
        full_width: ((x + width).ceil() - x.floor()) as u32,
        full_height: ((y + height).ceil() - y.floor()) as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clips_partially_scrolled_views_inwards() {
        let slot = clip(
            [
                120.5, -50.5, 400.0, 300.0, 120.5, 80.5, 520.5, 220.5, 1000.0, 800.0,
            ],
            (1000, 800),
        )
        .unwrap();
        assert_eq!(
            slot,
            Clip {
                x: 121,
                y: 81,
                width: 399,
                height: 139,
                offset_x: 1,
                offset_y: 132,
                full_width: 401,
                full_height: 301
            }
        );
        assert!(clip([0.0; 10], (1000, 800)).is_none());
    }
    #[test]
    fn rejects_nonfinite_inverted_outside_and_mismatched_clips() {
        let rect = [
            120.0, 80.0, 400.0, 300.0, 120.0, 80.0, 520.0, 380.0, 1000.0, 800.0,
        ];
        assert!(clip(rect, (1000, 800)).is_some());
        for (index, value) in [
            (0, f64::NAN),
            (1, f64::INFINITY),
            (2, 16385.0),
            (3, -1.0),
            (4, -1.0),
            (5, 79.0),
            (6, 521.0),
            (7, 801.0),
            (8, 9999.0),
            (9, 400.0),
            (6, 120.0),
        ] {
            let mut bad = rect;
            bad[index] = value;
            assert!(clip(bad, (1000, 800)).is_none(), "{bad:?}");
        }
        assert!(clip(rect, (0, 800)).is_none());
    }
}
