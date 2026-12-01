//! Geometry for the fixed local diagnostic only; no document coordinates grant authority.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slot {
    pub x: i32,
    pub y: i32,
}

/// The first proof supports a fully visible, unzoomed 300x120 child only.
/// Round inwards so fractional CSS coordinates never cover neighboring prose.
pub fn slot(rect: [f64; 6], allocation: (i32, i32)) -> Option<Slot> {
    let [x, y, width, height, viewport_width, viewport_height] = rect;
    if rect.iter().any(|value| !value.is_finite())
        || allocation.0 <= 0
        || allocation.1 <= 0
        || (viewport_width - f64::from(allocation.0)).abs() > 1.0
        || (viewport_height - f64::from(allocation.1)).abs() > 1.0
        || width < 304.0
        || height < 124.0
        || x < 0.0
        || y < 0.0
        || x + width > viewport_width
        || y + height > viewport_height
    {
        return None;
    }
    Some(Slot {
        x: x.ceil() as i32 + 1,
        y: y.ceil() as i32 + 1,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rounds_inwards_and_rejects_occluded_or_mismatched_viewports() {
        assert_eq!(
            slot([221.5, 280.5, 304.0, 124.0, 1200.0, 820.0], (1200, 820)),
            Some(Slot { x: 223, y: 282 })
        );
        for rect in [
            [-0.1, 200.0, 304.0, 124.0, 1200.0, 820.0],
            [900.0, 200.0, 304.0, 124.0, 1200.0, 820.0],
            [200.0, 700.0, 304.0, 124.0, 1200.0, 820.0],
            [200.0, 200.0, 303.0, 124.0, 1200.0, 820.0],
            [200.0, 200.0, 304.0, 123.0, 1200.0, 820.0],
            [200.0, 200.0, 304.0, 124.0, 600.0, 410.0],
            [f64::NAN, 200.0, 304.0, 124.0, 1200.0, 820.0],
            [200.0, f64::INFINITY, 304.0, 124.0, 1200.0, 820.0],
        ] {
            assert_eq!(slot(rect, (1200, 820)), None, "{rect:?}");
        }
    }
}
