use super::{FRAME, FX, FY, VIEWS};

const PRESETS: [(f64, f64); 4] = [(45., 28.), (0., 8.), (90., 8.), (160., 12.)];

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct View {
    pub yaw: f64,
    pub pitch: f64,
    pub zoom: f64,
    pub base: usize,
}

impl Default for View {
    fn default() -> Self {
        Self::preset(0)
    }
}

impl View {
    pub fn preset(base: usize) -> Self {
        let (yaw, pitch) = PRESETS[base];
        Self {
            yaw,
            pitch,
            zoom: 1.,
            base,
        }
    }

    pub fn arg(self) -> String {
        if self == Self::preset(self.base) {
            VIEWS[self.base].to_string()
        } else {
            format!("orbit:{}:{}:{}", self.yaw, self.pitch, self.zoom)
        }
    }

    pub fn zoomed(mut self, delta: i32) -> Self {
        self.zoom = (self.zoom * 1.15_f64.powf(delta as f64 / 120.)).clamp(0.25, 6.);
        self
    }
}

pub fn over_model(x: i32, y: i32) -> bool {
    (FX..FX + FRAME).contains(&x) && (FY..FY + FRAME).contains(&y)
}

pub struct Drag {
    pub start: (i32, i32),
    pub moved: bool,
    view: View,
}

impl Drag {
    pub fn new(start: (i32, i32), view: View) -> Self {
        Self {
            start,
            view,
            moved: false,
        }
    }

    pub fn orbit(&mut self, x: i32, y: i32) -> Option<View> {
        let (dx, dy) = (x - self.start.0, y - self.start.1);
        self.moved |= dx.abs().max(dy.abs()) >= 4;
        if !self.moved {
            return None;
        }
        let degrees = 180. / FRAME as f64;
        Some(View {
            yaw: (self.view.yaw + dx as f64 * degrees).rem_euclid(360.),
            pitch: (self.view.pitch + dy as f64 * degrees).clamp(-89., 89.),
            ..self.view
        })
    }
}

#[test]
fn drag_threshold_wrap_and_wheel_limits() {
    let front = View::preset(1);
    assert_eq!(front.arg(), "front");
    let mut drag = Drag::new((FX, FY), front);
    assert!(drag.orbit(FX + 2, FY - 3).is_none());
    let v = drag.orbit(FX - FRAME / 2, FY + FRAME).unwrap();
    assert_eq!(v.arg(), "orbit:270:89:1");
    assert_eq!(drag.orbit(FX, FY), Some(front));
    assert_eq!(v.zoomed(12000).zoom, 6.);
    assert_eq!(v.zoomed(-12000).zoom, 0.25);
    assert_eq!(v.zoomed(120).zoom, 1.15);
}
