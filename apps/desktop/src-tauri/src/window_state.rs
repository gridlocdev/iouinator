//! Where the window opens (PRD §9): the size and place it had when it last closed, kept on a screen that is
//! still there. All sizes are in logical pixels, as the Electron versions saved them.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SavedWindow {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
    /// The page's zoom (View > Zoom In), 1 for actual size.
    #[serde(default = "actual_size")]
    pub zoom: f64,
}

fn actual_size() -> f64 {
    1.0
}

impl SavedWindow {
    pub fn rect(&self) -> Rect {
        Rect { x: self.x, y: self.y, width: self.width, height: self.height }
    }
}

/// The saved window, or None when the file doesn't hold one.
pub fn parse_saved_window(raw: serde_json::Value) -> Option<SavedWindow> {
    let saved: SavedWindow = serde_json::from_value(raw).ok()?;
    (saved.width > 0.0 && saved.height > 0.0).then_some(saved)
}

fn overlap(a: Rect, b: Rect) -> f64 {
    let w = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let h = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    if w > 0.0 && h > 0.0 { w * h } else { 0.0 }
}

/// `value` moved into `low`–`high`; `low` wins when there is no room.
fn within(value: f64, low: f64, high: f64) -> f64 {
    value.min(high).max(low)
}

/// Where to open the window. The saved bounds go on the screen they overlap most, shrunk to fit its usable area
/// and moved fully onto it; bounds on no screen any more (a display unplugged) open centred on `fallback`, at the
/// saved size as far as it fits. Nothing saved: `fallback`.
pub fn place_window(saved: Option<Rect>, areas: &[Rect], fallback: Rect, min: (f64, f64)) -> Rect {
    let Some(saved) = saved else { return fallback };
    let best = areas.iter().copied().max_by(|a, b| overlap(saved, *a).total_cmp(&overlap(saved, *b)));
    let screen = best.filter(|area| overlap(saved, *area) > 0.0);
    let target = screen.unwrap_or(fallback);
    let width = within(saved.width, min.0.min(target.width), target.width);
    let height = within(saved.height, min.1.min(target.height), target.height);
    let (x, y) = if screen.is_some() {
        (
            within(saved.x, target.x, target.x + target.width - width),
            within(saved.y, target.y, target.y + target.height - height),
        )
    } else {
        (
            target.x + ((target.width - width) / 2.0).round(),
            target.y + ((target.height - height) / 2.0).round(),
        )
    };
    Rect { x, y, width, height }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MIN: (f64, f64) = (560.0, 400.0);
    const MAIN: Rect = Rect { x: 0.0, y: 25.0, width: 1440.0, height: 875.0 };
    const RIGHT: Rect = Rect { x: 1440.0, y: 0.0, width: 1920.0, height: 1080.0 };

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect { x, y, width, height }
    }

    #[test]
    fn opens_where_it_was() {
        for saved in [rect(100.0, 80.0, 900.0, 700.0), rect(1600.0, 100.0, 1000.0, 800.0)] {
            assert_eq!(place_window(Some(saved), &[MAIN, RIGHT], MAIN, MIN), saved);
        }
    }

    #[test]
    fn opens_at_the_fallback_when_nothing_was_saved() {
        assert_eq!(place_window(None, &[MAIN], MAIN, MIN), MAIN);
    }

    #[test]
    fn moves_a_window_that_hangs_off_the_edge_back_on_and_shrinks_one_too_big() {
        let saved = rect(1200.0, -50.0, 900.0, 2000.0);
        assert_eq!(place_window(Some(saved), &[MAIN], MAIN, MIN), rect(540.0, 25.0, 900.0, 875.0));
        let small = rect(10.0, 30.0, 100.0, 100.0);
        assert_eq!(place_window(Some(small), &[MAIN], MAIN, MIN), rect(10.0, 30.0, 560.0, 400.0));
    }

    #[test]
    fn centres_a_window_whose_screen_is_gone() {
        let saved = rect(2000.0, 200.0, 1000.0, 700.0);
        assert_eq!(place_window(Some(saved), &[MAIN], MAIN, MIN), rect(220.0, 113.0, 1000.0, 700.0));
    }

    #[test]
    fn reads_what_the_electron_versions_saved_and_refuses_anything_else() {
        let old = json!({ "x": 1, "y": 2, "width": 300, "height": 200, "maximized": true });
        let saved = parse_saved_window(old).unwrap();
        assert_eq!((saved.rect(), saved.maximized, saved.zoom), (rect(1.0, 2.0, 300.0, 200.0), true, 1.0));
        assert!(parse_saved_window(json!({ "x": 1, "y": 2, "width": 0, "height": 200 })).is_none());
        assert!(parse_saved_window(json!("nope")).is_none());
        assert!(parse_saved_window(json!({ "x": "1", "y": 2, "width": 3, "height": 4 })).is_none());
    }

    #[test]
    fn is_saved_whole_with_no_temporary_file_left() {
        let temp = crate::testing::temp_dir();
        let file = temp.path().join("window-state.json");
        let saved = SavedWindow { x: 10.0, y: 20.0, width: 500.0, height: 640.0, maximized: true, zoom: 1.2 };
        crate::files::write_json(&file, &saved).unwrap();
        assert_eq!(crate::files::read_json(&file).and_then(parse_saved_window), Some(saved));
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 1);
    }
}
