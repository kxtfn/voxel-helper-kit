#![cfg_attr(not(test), windows_subsystem = "windows")]
// Win32 desktop client. No HTML renderer, network service or external crates.
mod camera;
mod draft;
mod material;
mod spin;
mod timeline;
use camera::{over_model, Drag, View};
use draft::Draft;
use std::{
    cell::RefCell,
    collections::HashMap,
    io::Write,
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::mpsc::{channel, Receiver},
    thread,
    time::Instant,
};
type H = isize;
type Rect = [i32; 4];
const W: i32 = 1080;
const HEIGHT: i32 = 700;
const ROWS: usize = 14;
const VIEWS: [&str; 4] = ["iso", "front", "side", "back"];
const EXPORT: [&str; 3] = ["glb", "unity", "roblox"];
const WHITE: u32 = 0xf0f4fc;
const MUTED: u32 = 0xa4b1c6;
const ACCENT: u32 = 0x65e5c4;
const BG: u32 = 0x161c26;
const PANEL: u32 = 0x10151e;
const FRAME: i32 = 440;
const FX: i32 = 288;
const FY: i32 = 129;
const PIXELS: usize = 512 * 512 * 4;
const TABS: [&str; 3] = ["Геометрия", "Материал", "Анимация"];
const TAB_LEFT: i32 = 296;
const TAB_WIDTH: i32 = 126;
#[derive(Clone, Copy, Default, PartialEq)]
enum Panel {
    #[default]
    Geometry,
    Material,
    Animation,
}
#[repr(C)]
struct ChooseColor {
    size: u32,
    owner: H,
    instance: H,
    color: u32,
    custom: *mut u32,
    flags: u32,
    data: H,
    hook: H,
    template: H,
}
#[link(name = "comdlg32")]
extern "system" {
    fn ChooseColorW(options: *mut ChooseColor) -> i32;
}
unsafe fn choose_color(hwnd: H, initial: u32) -> Option<u32> {
    let mut custom = [0xffffffu32; 16];
    let mut options = ChooseColor {
        size: std::mem::size_of::<ChooseColor>() as u32,
        owner: hwnd,
        instance: 0,
        color: rgb(initial),
        custom: custom.as_mut_ptr(),
        flags: 3,
        data: 0,
        hook: 0,
        template: 0,
    };
    (ChooseColorW(&mut options) != 0).then(|| rgb(options.color))
}
#[repr(C)]
struct Class {
    size: u32,
    style: u32,
    proc: unsafe extern "system" fn(H, u32, usize, isize) -> isize,
    extra: i32,
    win_extra: i32,
    module: H,
    icon: H,
    cursor: H,
    brush: H,
    menu: usize,
    name: *const u16,
    small_icon: H,
}
#[repr(C)]
#[derive(Default)]
struct Msg {
    window: H,
    id: u32,
    w: usize,
    l: isize,
    time: u32,
    x: i32,
    y: i32,
    private: u32,
}
#[link(name = "user32")]
extern "system" {
    fn RegisterClassExW(class: *const Class) -> u16;
    fn GetSystemMetrics(index: i32) -> i32;
    fn LoadImageW(module: H, id: usize, kind: u32, w: i32, h: i32, flags: u32) -> H;
    fn DrawIconEx(
        dc: H,
        x: i32,
        y: i32,
        icon: H,
        width: i32,
        height: i32,
        step: u32,
        brush: H,
        flags: u32,
    ) -> i32;
    fn CreateWindowExW(
        ex: u32,
        class: *const u16,
        title: *const u16,
        style: u32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        parent: H,
        menu: H,
        module: H,
        data: usize,
    ) -> H;
    fn DefWindowProcW(hwnd: H, id: u32, w: usize, l: isize) -> isize;
    fn GetMessageW(msg: *mut Msg, hwnd: H, lo: u32, hi: u32) -> i32;
    fn TranslateMessage(msg: *const Msg) -> i32;
    fn DispatchMessageW(msg: *const Msg) -> isize;
    fn LoadCursorW(module: H, id: usize) -> H;
    fn PostQuitMessage(code: i32);
    fn SetTimer(hwnd: H, id: usize, ms: u32, cb: usize) -> usize;
    fn InvalidateRect(hwnd: H, rect: usize, erase: i32) -> i32;
    fn GetClientRect(hwnd: H, rect: *mut Rect) -> i32;
    fn ScreenToClient(hwnd: H, point: *mut [i32; 2]) -> i32;
    fn SetCapture(hwnd: H) -> H;
    fn GetCapture() -> H;
    fn ReleaseCapture() -> i32;
    fn BeginPaint(hwnd: H, ps: *mut [usize; 16]) -> H;
    fn EndPaint(hwnd: H, ps: *const [usize; 16]) -> i32;
    fn FillRect(dc: H, r: *const Rect, b: H) -> i32;
    fn DrawTextW(dc: H, s: *const u16, n: i32, r: *mut Rect, flags: u32) -> i32;
    fn MessageBoxW(hwnd: H, msg: *const u16, title: *const u16, flags: u32) -> i32;
    fn ShowWindow(hwnd: H, mode: i32) -> i32;
    fn DestroyWindow(hwnd: H) -> i32;
    fn GetKeyState(key: i32) -> i16;
}
#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(name: usize) -> H;
}
#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(src: H) -> H;
    fn DeleteDC(dc: H) -> i32;
    fn CreateDIBSection(
        dc: H,
        info: *const [i32; 10],
        usage: u32,
        bits: *mut *mut u8,
        section: H,
        offset: u32,
    ) -> H;
    fn CreateSolidBrush(color: u32) -> H;
    fn SelectObject(dc: H, obj: H) -> H;
    fn DeleteObject(obj: H) -> i32;
    fn CreateFontW(
        height: i32,
        width: i32,
        esc: i32,
        ori: i32,
        weight: i32,
        italic: u32,
        line: u32,
        strike: u32,
        charset: u32,
        out: u32,
        clip: u32,
        quality: u32,
        pitch: u32,
        name: *const u16,
    ) -> H;
    fn SetTextColor(dc: H, c: u32) -> u32;
    fn SetBkMode(dc: H, m: i32) -> i32;
    fn StretchDIBits(
        dc: H,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        data: *const u8,
        info: *const [i32; 10],
        mode: u32,
        rop: u32,
    ) -> i32;
    fn StretchBlt(
        dc: H,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        src: H,
        sx: i32,
        sy: i32,
        sw: i32,
        sh: i32,
        rop: u32,
    ) -> i32;
    fn SetStretchBltMode(dc: H, mode: i32) -> i32;
    fn GdiFlush() -> i32;
}
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
fn studio_icon(size: i32) -> H {
    // Load the closest size from resource 1. Windows owns LR_SHARED handles.
    unsafe { LoadImageW(GetModuleHandleW(0), 1, 1, size, size, 0x8000) }
}
fn rgb(c: u32) -> u32 {
    c.swap_bytes() >> 8
}
fn info(w: i32, h: i32) -> [i32; 10] {
    [40, w, -h, 0x200001, 0, 0, 0, 0, 0, 0]
}
struct Surface {
    dc: H,
    bmp: H,
    old: H,
    data: *mut u8,
}
impl Surface {
    fn new() -> Self {
        unsafe {
            let dc = CreateCompatibleDC(0);
            let mut data = std::ptr::null_mut();
            let bmp = CreateDIBSection(dc, &info(W, HEIGHT), 0, &mut data, 0, 0);
            assert!(dc != 0 && bmp != 0 && !data.is_null());
            let old = SelectObject(dc, bmp);
            SetBkMode(dc, 1);
            Self { dc, bmp, old, data }
        }
    }
    fn rect(&self, x: i32, y: i32, w: i32, h: i32, c: u32) {
        unsafe {
            let b = CreateSolidBrush(rgb(c));
            FillRect(self.dc, &[x, y, x + w, y + h], b);
            DeleteObject(b);
        }
    }
    fn label(
        &self,
        s: &str,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        size: i32,
        c: u32,
        bold: bool,
        center: bool,
    ) {
        unsafe {
            let f = CreateFontW(
                -size,
                0,
                0,
                0,
                if bold { 600 } else { 400 },
                0,
                0,
                0,
                1,
                0,
                0,
                5,
                0,
                wide("Segoe UI").as_ptr(),
            );
            let prev = SelectObject(self.dc, f);
            SetTextColor(self.dc, rgb(c));
            DrawTextW(
                self.dc,
                wide(s).as_ptr(),
                -1,
                &mut [x, y, x + w, y + h],
                0x8824 | center as u32,
            );
            SelectObject(self.dc, prev);
            DeleteObject(f);
        }
    }
}
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            DeleteObject(self.bmp);
            DeleteDC(self.dc);
        }
    }
}

fn node(args: &[&str], draft: Option<&str>) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new("node.exe");
    cmd.arg("tools/desktop.mjs")
        .args(args)
        .creation_flags(0x08000000)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if draft.is_some() {
        cmd.arg("--draft").stdin(Stdio::piped());
    }
    let mut child = cmd.spawn().map_err(|e| format!("Node.js: {e}"))?;
    let sent = draft.map(|s| child.stdin.take().unwrap().write_all(s.as_bytes()));
    let out = child
        .wait_with_output()
        .map_err(|e| format!("Node.js: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    if let Some(Err(e)) = sent {
        return Err(format!("Node.js: {e}"));
    }
    if args[0] == "interactive" && out.stdout.len() < PIXELS {
        return Err("Некорректный размер кадра".into());
    }
    Ok(out.stdout)
}
type Job = Receiver<Result<Vec<u8>, String>>;
type ClipTime = Option<(String, f64)>;
#[derive(Clone, PartialEq, Debug)]
enum Task {
    List,
    Parts(String),
    Preview(String, View, String, String, ClipTime),
    Pick(String, View, i32, i32, String, ClipTime),
    Frames(String, View, String, String, usize),
    Save(String, String),
    Export(String, usize, String),
}
impl Task {
    fn run(&self) -> Result<Vec<u8>, String> {
        match self {
            Self::List => node(&["list"], None),
            Self::Parts(id) => node(&["parts", id], None),
            Self::Preview(id, v, d, key, time) => {
                let view = v.arg();
                let mut args = vec!["interactive", id.as_str(), &view];
                let seconds;
                if let Some((clip, t)) = time {
                    seconds = t.to_string();
                    args.extend(["--time", clip, &seconds]);
                }
                if !key.is_empty() {
                    args.extend(["--selected", key]);
                }
                node(&args, Some(d))
            }
            Self::Pick(id, v, x, y, d, time) => {
                let (x, y) = (x.to_string(), y.to_string());
                let view = v.arg();
                let mut args = vec!["pick", id.as_str(), &view, &x, &y];
                let seconds;
                if let Some((clip, t)) = time {
                    seconds = t.to_string();
                    args.extend(["--time", clip, &seconds]);
                }
                node(&args, Some(d))
            }
            Self::Frames(id, v, d, clip, count) => {
                let data = node(&["frames", id, &v.arg(), clip, &count.to_string()], Some(d))?;
                if data.len() != PIXELS * count {
                    return Err(format!("{clip}: неверный размер кадров"));
                }
                Ok(data)
            }
            Self::Export(id, i, d) => node(&[EXPORT[*i], id], Some(d)),
            Self::Save(id, d) => node(&["save", id], Some(d)),
        }
    }
}
#[derive(Default)]
struct App {
    all: Vec<String>,
    items: Vec<String>,
    filter: String,
    selected: usize,
    offset: usize,
    view: View,
    mesh: Option<spin::Mesh>,
    drag: Option<Drag>,
    wheel_time: Option<Instant>,
    frame: Vec<u8>,
    panel: Panel,
    frames: Option<(Task, Vec<u8>)>,
    last_tick: Option<Instant>,
    job: Option<(Task, Job)>,
    docs: HashMap<String, Draft>,
    queued: Option<Task>,
    pending: bool,
    status: String,
    error: bool,
    path: String,
}
impl App {
    fn quick_frame(&mut self) {
        if let Some(mesh) = &self.mesh {
            self.frame = mesh.render(self.view.yaw, self.view.pitch, self.view.zoom);
        }
    }
    fn set_view(&mut self, view: View) {
        self.pause();
        self.view = view;
        self.frames = None;
        self.pending = self.doc().is_some() || self.pending;
        self.status.clear();
        self.error = false;
        self.path.clear();
        self.quick_frame();
    }
    fn begin_orbit(&mut self, x: i32, y: i32) -> bool {
        if !over_model(x, y) || self.busy() || self.frame.is_empty() || self.doc().is_none() {
            return false;
        }
        self.pause();
        self.drag = Some(Drag::new((x, y), self.view));
        true
    }
    fn move_orbit(&mut self, x: i32, y: i32) -> bool {
        let Some(view) = self.drag.as_mut().and_then(|d| d.orbit(x, y)) else {
            return false;
        };
        if view == self.view {
            return false;
        }
        self.set_view(view);
        true
    }
    fn end_orbit(&mut self, click: bool) {
        if let Some(drag) = self.drag.take() {
            if !drag.moved && click {
                self.click(drag.start.0, drag.start.1)
            }
        }
    }
    fn wheel(&mut self, x: i32, y: i32, delta: i32) {
        if self.drag.is_some() || delta == 0 {
            return;
        }
        if over_model(x, y) {
            if !self.busy() && self.doc().is_some() {
                self.set_view(self.view.zoomed(delta));
                self.wheel_time = Some(Instant::now());
            }
        } else if (0..280).contains(&x) && (0..HEIGHT).contains(&y) {
            self.scroll(if delta > 0 { -4 } else { 4 });
        }
    }
    fn pause(&mut self) {
        self.last_tick = None;
        if let Some(d) = self.doc_mut() {
            d.timeline.pause()
        }
    }
    fn clip_time(&self) -> ClipTime {
        if self.panel == Panel::Animation {
            self.doc()?.timeline.preview()
        } else {
            None
        }
    }
    fn panel(&mut self, index: usize) {
        if self.busy() {
            return;
        }
        let panel = [Panel::Geometry, Panel::Material, Panel::Animation][index];
        if panel != self.panel {
            self.pause();
            self.panel = panel;
            self.pending |= self.doc().is_some();
            self.status.clear();
            self.path.clear();
        }
    }
    // At most one clip is cached. The task includes its asset, draft, view and name.
    fn display_frame(&mut self) {
        let Some((_, time)) = self.clip_time() else {
            return;
        };
        let Some((length, looping)) = self.doc().and_then(|d| d.timeline.playback()) else {
            return;
        };
        let Some((Task::Frames(_, _, _, _, count), frames)) = &self.frames else {
            return;
        };
        let intervals = if looping { *count } else { count - 1 };
        let k = ((time / length * intervals as f64).round() as usize).min(intervals);
        let offset = k % count * PIXELS;
        self.mesh = None;
        self.frame.clear();
        self.frame
            .extend_from_slice(&frames[offset..offset + PIXELS]);
    }
    fn advance(&mut self) -> bool {
        if self.panel != Panel::Animation
            || self.frames.is_none()
            || !self.doc().is_some_and(|d| d.timeline.playing())
        {
            self.last_tick = None;
            return false;
        }
        let now = Instant::now();
        let Some(previous) = self.last_tick.replace(now) else {
            return false;
        };
        if self
            .doc_mut()
            .unwrap()
            .timeline
            .tick((now - previous).as_secs_f64())
        {
            self.display_frame();
            return true;
        }
        false
    }
    fn doc(&self) -> Option<&Draft> {
        self.docs.get(self.items.get(self.selected)?)
    }
    fn doc_mut(&mut self) -> Option<&mut Draft> {
        self.docs.get_mut(self.items.get(self.selected)?)
    }
    fn busy(&self) -> bool {
        self.queued.is_some()
            || matches!(
                self.job,
                Some((
                    Task::Save(..) | Task::Export(..) | Task::List | Task::Pick(..),
                    _
                ))
            )
    }
    fn update(&mut self, action: impl FnOnce(&mut Draft) -> Result<bool, String>) {
        if self.busy() {
            return;
        }
        let Some(doc) = self.doc_mut() else { return };
        match action(doc) {
            Ok(true) => {
                self.status.clear();
                self.path.clear();
                self.pending = true;
            }
            Err(error) => {
                self.error = true;
                self.status = error;
            }
            _ => {}
        }
    }
    fn color(&mut self, color: u32) {
        self.update(|doc| {
            let Some(mut v) = doc.current() else {
                return Ok(false);
            };
            v.color = Some(color);
            doc.update(Some(v))
        });
    }
    fn write(&mut self, export: Option<usize>) {
        if self.busy() {
            return;
        }
        self.pause();
        let Some(d) = self.doc() else { return };
        let task = match export {
            Some(i) => Task::Export(self.id(), i, d.tsv()),
            None if d.dirty() => Task::Save(self.id(), d.tsv()),
            _ => return,
        };
        if self.job.is_some() {
            self.queued = Some(task)
        } else {
            self.start(task)
        }
    }
    fn id(&self) -> String {
        self.items.get(self.selected).cloned().unwrap_or_default()
    }
    fn start(&mut self, task: Task) {
        if self.error {
            self.status.clear();
            self.path.clear();
        }
        let (tx, rx) = channel();
        let work = task.clone();
        thread::spawn(move || {
            let _ = tx.send(work.run());
        });
        self.job = Some((task, rx));
        self.error = false;
    }
    fn refresh(&mut self) {
        self.pause();
        self.items = self
            .all
            .iter()
            .filter(|id| id.to_lowercase().contains(&self.filter.to_lowercase()))
            .cloned()
            .collect();
        self.offset = 0;
        self.select(0);
    }
    fn select(&mut self, n: usize) {
        self.pause();
        self.frames = None;
        self.mesh = None;
        self.drag = None;
        self.wheel_time = None;
        if self.selected != n {
            self.view.zoom = 1.;
        }
        self.selected = n.min(self.items.len().saturating_sub(1));
        self.offset = self
            .offset
            .min(self.selected)
            .max((self.selected + 1).saturating_sub(ROWS));
        self.frame.clear();
        self.path.clear();
        self.status.clear();
        self.error = false;
        self.pending = !self.items.is_empty();
    }
    fn poll(&mut self) -> bool {
        let mut changed = false;
        if let Some((_, rx)) = &self.job {
            let result = match rx.try_recv() {
                Ok(r) => r,
                Err(std::sync::mpsc::TryRecvError::Empty) => return false,
                Err(_) => Err("Процесс остановлен".into()),
            };
            let (task, _) = self.job.take().unwrap();
            changed = true;
            let current = match &task {
                Task::Preview(id, v, d, ..)
                | Task::Pick(id, v, _, _, d, ..)
                | Task::Frames(id, v, d, ..) => {
                    !self.pending
                        && *id == self.id()
                        && *v == self.view
                        && self.doc().is_some_and(|doc| doc.tsv() == *d)
                }
                Task::Parts(id) => *id == self.id(),
                _ => true,
            };
            // While orbiting a paused animation the first reply can already be
            // stale in screen space, but its world-space mesh is still usable.
            if !current && self.mesh.is_none() {
                if let (Task::Preview(id, _, draft, _, time), Ok(data)) = (&task, &result) {
                    if *id == self.id()
                        && *time == self.clip_time()
                        && self.doc().is_some_and(|doc| doc.tsv() == *draft)
                    {
                        self.mesh = spin::Mesh::parse(&data[PIXELS..]).ok();
                        self.quick_frame();
                    }
                }
            }
            if current {
                match result {
                    Err(msg) => {
                        if matches!(task, Task::Preview(..) | Task::Frames(..)) {
                            self.frame.clear();
                            self.pause();
                        }
                        self.error = true;
                        self.status = msg;
                    }
                    Ok(data) => match task {
                        Task::List => {
                            let selected = self.id();
                            self.docs.retain(|_, d| d.dirty());
                            self.all = String::from_utf8_lossy(&data)
                                .lines()
                                .filter(|s| !s.is_empty())
                                .map(String::from)
                                .collect();
                            self.refresh();
                            if let Some(i) = self.items.iter().position(|v| *v == selected) {
                                self.select(i);
                            }
                        }
                        Task::Parts(id) => match Draft::parse(&data) {
                            Ok(doc) => {
                                self.docs.insert(id, doc);
                                self.pending = true;
                            }
                            Err(msg) => {
                                self.status = msg;
                                self.error = true;
                                self.pending = false;
                            }
                        },
                        Task::Pick(..) => {
                            let text = String::from_utf8_lossy(&data);
                            self.status = if self.doc_mut().is_some_and(|doc| doc.pick(text.trim()))
                            {
                                self.pending = true;
                                String::new()
                            } else {
                                "В этой точке нет редактируемой детали".into()
                            };
                            self.path.clear();
                        }
                        Task::Preview(..) => {
                            let mut data = data;
                            match spin::Mesh::parse(&data[PIXELS..]) {
                                Ok(mesh) => self.mesh = Some(mesh),
                                Err(e) => {
                                    self.mesh = None;
                                    self.error = true;
                                    self.status = e;
                                }
                            }
                            data.truncate(PIXELS);
                            self.frame = data;
                            self.pending = false;
                        }
                        Task::Frames(..) => {
                            self.frames = Some((task, data));
                            self.last_tick = Some(Instant::now());
                            self.display_frame();
                        }
                        Task::Save(..) | Task::Export(..) => {
                            if let Task::Save(id, _) = &task {
                                if let Some(doc) = self.docs.get_mut(id) {
                                    doc.mark_saved();
                                }
                            }
                            self.path = String::from_utf8_lossy(&data)
                                .lines()
                                .next()
                                .unwrap_or("")
                                .into();
                            let action = if matches!(task, Task::Save(..)) {
                                "Черновик сохранён"
                            } else {
                                "Экспорт завершён"
                            };
                            self.status = format!("{action}   {}", self.path);
                        }
                    },
                }
            }
        }
        if let Some(task) = self.queued.take() {
            self.start(task);
            changed = true;
        } else if self.pending {
            if self.mesh.is_some()
                && (self.drag.is_some()
                    || self
                        .wheel_time
                        .is_some_and(|t| t.elapsed().as_millis() < 120))
            {
                return changed;
            }
            self.wheel_time = None;
            self.pending = false;
            let Some(doc) = self.doc() else {
                self.start(Task::Parts(self.id()));
                return true;
            };
            let time = self.clip_time();
            if let (Some((clip, _)), Some((length, _))) = (&time, doc.timeline.playback()) {
                let count = (length * 16.0).ceil().clamp(2.0, 32.0) as usize;
                let task = Task::Frames(self.id(), self.view, doc.tsv(), clip.clone(), count);
                if doc.timeline.playing() {
                    if self.frames.as_ref().is_some_and(|(key, _)| *key == task) {
                        self.display_frame();
                        self.last_tick = Some(Instant::now());
                    } else {
                        self.frames = None;
                        self.start(task);
                    }
                    return true;
                }
            }
            let key = if time.is_some() {
                String::new()
            } else {
                doc.parts
                    .get(doc.selected)
                    .map(|p| p.0.clone())
                    .unwrap_or_default()
            };
            self.start(Task::Preview(self.id(), self.view, doc.tsv(), key, time));
            changed = true;
        } else if self.advance() {
            changed = true;
        }
        changed
    }
    fn scroll(&mut self, delta: isize) {
        self.offset = self
            .offset
            .saturating_add_signed(delta)
            .min(self.items.len().saturating_sub(ROWS));
    }
    fn click(&mut self, x: i32, y: i32) {
        if (TAB_LEFT..TAB_LEFT + TAB_WIDTH * 3).contains(&x) && (0..64).contains(&y) {
            self.panel(((x - TAB_LEFT) / TAB_WIDTH) as usize)
        } else if (14..266).contains(&x) && (162..610).contains(&y) {
            let i = self.offset + ((y - 162) / 32) as usize;
            if i < self.items.len() {
                self.select(i)
            }
        } else if (544..1048).contains(&x) && (85..121).contains(&y) {
            self.set_view(View::preset(((x - 544) / 126) as usize))
        } else if over_model(x, y) {
            if self.job.is_none() && !self.pending && !self.frame.is_empty() {
                self.pause();
                if let Some(doc) = self.doc().filter(|d| !d.parts.is_empty()) {
                    self.start(Task::Pick(
                        self.id(),
                        self.view,
                        (x - FX) * 512 / FRAME,
                        (y - FY) * 512 / FRAME,
                        doc.tsv(),
                        self.clip_time(),
                    ));
                }
            }
        } else if (752..1048).contains(&x) && (132..570).contains(&y) && !self.busy() {
            match y {
                144..=479 if self.panel == Panel::Animation => {
                    self.update(|d| d.timeline_click(x, y))
                }
                220..=479 if self.panel == Panel::Material => {
                    self.update(|d| material::click(d, x, y))
                }
                144..=179 if x < 798 || x >= 1002 => {
                    if let Some(d) = self.doc_mut() {
                        d.step(if x < 798 { -1 } else { 1 });
                        self.pending = true;
                    }
                }
                221..=436 if x >= 912 && (y - 221) % 36 < 31 => {
                    let idx = ((y - 221) / 36) as usize;
                    let delta = if x < 980 { -1 } else { 1 };
                    self.update(|doc| {
                        let Some(mut v) = doc.current() else {
                            return Ok(false);
                        };
                        let (lo, hi) = if idx < 3 { (-4096, 4096) } else { (1, 256) };
                        v.xyz[idx] = (v.xyz[idx] + delta).clamp(lo, hi);
                        doc.update(Some(v))
                    });
                }
                487..=520 if x < 948 => self.update(|d| Ok(d.history(x >= 850))),
                487..=520 => match self.panel {
                    Panel::Geometry => self.update(|d| d.update(None)),
                    Panel::Material => self.update(material::reset),
                    Panel::Animation => self.update(Draft::reset_timeline),
                },
                529..=567 => self.write(None),
                _ => {}
            }
        } else if (316..1048).contains(&x) && (583..627).contains(&y) {
            self.write(Some(((x - 316) / 244) as usize))
        } else if (220..266).contains(&x) && (105..147).contains(&y) {
            self.filter.clear();
            self.refresh()
        } else if (16..264).contains(&x) && (619..644).contains(&y) && self.job.is_none() {
            self.start(Task::List)
        } else if y >= 650 && !self.path.is_empty() && !self.error {
            if let Some(dir) = std::path::Path::new(&self.path)
                .parent()
                .filter(|p| p.is_dir())
            {
                let _ = Command::new("explorer.exe").arg(dir).spawn();
            }
        }
    }
    fn key(&mut self, k: usize) {
        self.keystroke(k, unsafe { GetKeyState(17) < 0 })
    }
    fn keystroke(&mut self, k: usize, ctrl: bool) {
        if ctrl {
            match k {
                48 => self.set_view(View::default()),
                49..=51 => self.panel(k - 49),
                83 => self.write(None),
                90 | 89 => self.update(|d| Ok(d.history(k == 89))),
                _ => {}
            }
            return;
        }
        match k {
            32 if self.panel == Panel::Animation => self.update(|d| Ok(d.timeline.toggle())),
            36 | 35 if self.panel == Panel::Animation => {
                self.update(|d| Ok(d.timeline.step(if k == 36 { -1 } else { 1 })))
            }
            38 | 40 => {
                self.select(
                    self.selected
                        .saturating_add_signed(if k == 38 { -1 } else { 1 }),
                )
            }
            37 | 39 => self.set_view(View::preset(
                (self.view.base + if k == 37 { 3 } else { 1 }) % 4,
            )),
            33 | 34 => self.select(self.selected.saturating_add_signed(if k == 33 {
                -(ROWS as isize)
            } else {
                ROWS as isize
            })),
            116 if self.job.is_none() => self.start(Task::List),
            _ => {}
        }
    }
    fn input(&mut self, k: usize) {
        match k {
            32 if self.panel == Panel::Animation => return,
            8 => {
                self.filter.pop();
            }
            27 => self.filter.clear(),
            _ => {
                if let Some(c) =
                    char::from_u32(k as u32).filter(|c| !c.is_control() && self.filter.len() < 96)
                {
                    self.filter.push(c)
                } else {
                    return;
                }
            }
        }
        self.refresh()
    }
}
impl App {
    fn inspector(&self, s: &Surface) {
        s.rect(736, 129, 328, 442, PANEL);
        let Some(d) = self.doc() else { return };
        let button = |title: &str, x, y, w, h, active: bool, primary: bool| {
            let enabled = active && !self.busy();
            s.rect(
                x,
                y,
                w,
                h,
                if !enabled {
                    0x1c2430
                } else if primary {
                    ACCENT
                } else {
                    0x293547
                },
            );
            s.label(
                title,
                x,
                y,
                w,
                h,
                15,
                if !enabled {
                    0x8291a6
                } else if primary {
                    PANEL
                } else {
                    WHITE
                },
                true,
                true,
            );
        };
        if self.panel == Panel::Animation {
            d.timeline.draw(s, self.busy());
        } else if let Some(value) = d.current() {
            button("←", 752, 144, 46, 35, true, false);
            button("→", 1002, 144, 46, 35, true, false);
            s.label(
                &format!("Деталь   {} / {}", d.selected + 1, d.parts.len()),
                800,
                144,
                200,
                35,
                16,
                WHITE,
                true,
                true,
            );
            let key = &d.parts[d.selected].0;
            s.label(key, 752, 181, 296, 34, 15, ACCENT, false, true);
            if self.panel == Panel::Material {
                material::draw(s, d);
            } else {
                for (i, title) in [
                    "Позиция X",
                    "Позиция Y",
                    "Позиция Z",
                    "Ширина",
                    "Высота",
                    "Глубина",
                ]
                .iter()
                .enumerate()
                {
                    let y = 221 + i as i32 * 36;
                    s.label(title, 752, y, 100, 31, 15, MUTED, false, false);
                    s.label(
                        &value.xyz[i].to_string(),
                        850,
                        y,
                        62,
                        31,
                        16,
                        WHITE,
                        true,
                        true,
                    );
                    button(
                        "−",
                        912,
                        y,
                        65,
                        31,
                        value.xyz[i] > if i < 3 { -4096 } else { 1 },
                        false,
                    );
                    button(
                        "+",
                        980,
                        y,
                        68,
                        31,
                        value.xyz[i] < if i < 3 { 4096 } else { 256 },
                        false,
                    );
                }
                s.label("Цвет", 752, 440, 64, 36, 15, MUTED, false, false);
                let color = value
                    .color
                    .map(|c| format!("#{c:06X}"))
                    .unwrap_or_else(|| "Выбрать".into());
                button(&color, 824, 440, 224, 36, true, false);
                s.rect(830, 446, 26, 24, value.color.unwrap_or(WHITE));
            }
        } else {
            s.label(
                "Нет редактируемых деталей",
                752,
                320,
                296,
                36,
                16,
                MUTED,
                false,
                true,
            );
        }
        button("Отменить", 752, 487, 94, 33, d.can_undo(), false);
        button("Повторить", 850, 487, 94, 33, d.can_redo(), false);
        button("Сбросить", 948, 487, 100, 33, d.count() > 0, false);
        let label = if d.dirty() {
            format!("Сохранить правки  ({})    Ctrl+S", d.count())
        } else if d.count() == 0 {
            "Исходная версия".into()
        } else {
            format!("Черновик сохранён  ({})", d.count())
        };
        button(&label, 752, 529, 296, 38, d.dirty(), true);
    }
    fn draw(&self, s: &Surface) {
        s.rect(0, 0, W, HEIGHT, BG);
        s.rect(0, 0, 280, HEIGHT, PANEL);
        s.rect(0, 0, W, 64, PANEL);
        s.rect(0, 64, W, 1, 0x293345);
        static LOGO: std::sync::OnceLock<H> = std::sync::OnceLock::new();
        let icon = *LOGO.get_or_init(|| studio_icon(32));
        if icon != 0 {
            unsafe {
                DrawIconEx(s.dc, 20, 16, icon, 32, 32, 0, 0, 3);
            }
        }
        s.label("Voxel Studio", 61, 0, 210, 64, 23, WHITE, true, false);
        for (i, title) in TABS.iter().enumerate() {
            let x = TAB_LEFT + i as i32 * TAB_WIDTH;
            let active = i == self.panel as usize;
            s.label(
                title,
                x,
                0,
                TAB_WIDTH,
                64,
                16,
                if active { ACCENT } else { MUTED },
                true,
                true,
            );
            if active {
                s.rect(x + 10, 62, TAB_WIDTH - 20, 3, ACCENT)
            }
        }
        s.label(
            if self.panel == Panel::Animation {
                "Пробел   Пуск / пауза       Home / End   Ключи"
            } else {
                "←  →   Ракурс      ↑  ↓   Модель      Ctrl+1–3   Вкладки"
            },
            682,
            0,
            382,
            64,
            15,
            MUTED,
            false,
            true,
        );
        s.label(
            &format!("Каталог    {} / {}", self.items.len(), self.all.len()),
            22,
            68,
            240,
            39,
            16,
            WHITE,
            true,
            false,
        );
        s.rect(16, 108, 248, 38, 0x202a39);
        s.label(
            if self.filter.is_empty() {
                "Введите имя для поиска"
            } else {
                &self.filter
            },
            28,
            108,
            204,
            38,
            15,
            if self.filter.is_empty() { MUTED } else { WHITE },
            false,
            false,
        );
        if !self.filter.is_empty() {
            s.label("×", 228, 108, 34, 38, 23, ACCENT, false, true)
        }
        for (i, id) in self.items.iter().enumerate().skip(self.offset).take(ROWS) {
            let y = 162 + ((i - self.offset) * 32) as i32;
            let active = i == self.selected;
            if active {
                s.rect(14, y, 248, 31, 0x1b3c40);
                s.rect(14, y, 3, 31, ACCENT)
            }
            if self.docs.get(id).is_some_and(Draft::dirty) {
                s.rect(246, y + 12, 7, 7, 0xffcb71);
            }
            s.label(
                id,
                28,
                y,
                212,
                31,
                16,
                if active { ACCENT } else { MUTED },
                active,
                false,
            );
        }
        let n = self.items.len() as i32;
        if n > ROWS as i32 {
            s.rect(
                269,
                162 + 448 * self.offset as i32 / n,
                3,
                448 * ROWS as i32 / n,
                0x415168,
            )
        }
        s.label(
            "Обновить каталог     F5",
            24,
            615,
            240,
            32,
            15,
            ACCENT,
            false,
            false,
        );
        s.label(&self.id(), 316, 78, 215, 48, 23, WHITE, true, false);
        for (i, name) in ["Изометрия", "Спереди", "Сбоку", "Сзади"]
            .iter()
            .enumerate()
        {
            let x = 544 + i as i32 * 126;
            s.rect(
                x,
                85,
                122,
                36,
                if self.view == View::preset(i) {
                    0x204342
                } else {
                    0x222c3b
                },
            );
            s.label(
                name,
                x,
                85,
                122,
                36,
                15,
                if self.view == View::preset(i) {
                    ACCENT
                } else {
                    MUTED
                },
                true,
                true,
            );
        }
        if self.frame.len() == 512 * 512 * 4 {
            unsafe {
                SetStretchBltMode(s.dc, 4);
                StretchDIBits(
                    s.dc,
                    FX,
                    FY,
                    FRAME,
                    FRAME,
                    0,
                    0,
                    512,
                    512,
                    self.frame.as_ptr(),
                    &info(512, 512),
                    0,
                    0x00cc0020,
                );
            }
        } else {
            let text = if self.error {
                "Ошибка загрузки"
            } else if self.job.is_some() || self.pending {
                "Загрузка…"
            } else {
                "Ничего не найдено"
            };
            s.label(text, FX, 310, FRAME, 60, 20, MUTED, false, true);
        }
        self.inspector(s);
        for (i, label) in ["Экспорт GLB", "Экспорт Unity", "Экспорт Roblox"]
            .iter()
            .enumerate()
        {
            let x = 316 + i as i32 * 244;
            let disabled = self.busy() || self.doc().is_none();
            s.rect(
                x,
                583,
                236,
                44,
                if disabled {
                    0x222b37
                } else if i == 0 {
                    ACCENT
                } else {
                    0x303e52
                },
            );
            s.label(
                label,
                x,
                583,
                236,
                44,
                17,
                if disabled {
                    MUTED
                } else if i == 0 {
                    PANEL
                } else {
                    WHITE
                },
                true,
                true,
            );
        }
        s.rect(0, 650, W, 50, 0x0d121a);
        let camera_hint=format!("ЛКМ и движение — поворот     Колесо — масштаб ({:.0}%)     Ctrl+0 — сброс     Щелчок — выбрать деталь",self.view.zoom*100.);
        let text = match &self.job {
            Some((Task::List, _)) => "Чтение каталога…",
            Some((Task::Parts(..), _)) => "Чтение деталей…",
            Some((Task::Save(..), _)) => "Сохранение черновика…",
            Some((Task::Pick(..), _)) => "Выбор детали…",
            Some((Task::Export(..), _)) => "Экспорт…",
            Some((Task::Frames(..), _)) => "Подготовка кадров для воспроизведения…",
            Some(_) => "Построение кадра…",
            None if self.status.is_empty() => &camera_hint,
            None => &self.status,
        };
        s.label(
            text,
            24,
            650,
            1030,
            50,
            15,
            if self.error { 0xff9a90 } else { MUTED },
            false,
            false,
        );
    }
}
thread_local! {static APP:RefCell<App>=RefCell::new(App::default());}
unsafe extern "system" fn window(hwnd: H, id: u32, w: usize, l: isize) -> isize {
    if id == 16 {
        let (writing, dirty) = APP.with(|cell| {
            let a = cell.borrow();
            (
                a.queued.is_some() || matches!(a.job, Some((Task::Save(..) | Task::Export(..), _))),
                a.docs.values().filter(|d| d.dirty()).count(),
            )
        });
        if writing {
            MessageBoxW(
                hwnd,
                wide("Дождитесь завершения записи файлов.").as_ptr(),
                wide("Voxel Studio").as_ptr(),
                64,
            );
            return 0;
        }
        if dirty > 0
            && MessageBoxW(
                hwnd,
                wide(&format!(
                    "Несохранённых моделей: {dirty}. Выйти и потерять правки?"
                ))
                .as_ptr(),
                wide("Voxel Studio").as_ptr(),
                0x124,
            ) != 6
        {
            return 0;
        }
    }
    if id == 2 {
        PostQuitMessage(0);
        return 0;
    }
    if id == 20 {
        return 1;
    }
    // Cancel a captured gesture without treating it as a click.
    if matches!(id, 0x215 | 0x1f | 5) {
        let cancelled = APP.with(|cell| {
            let Ok(mut a) = cell.try_borrow_mut() else {
                return false;
            };
            a.drag.take().is_some()
        });
        if cancelled && id != 0x215 && GetCapture() == hwnd {
            ReleaseCapture();
        }
        return DefWindowProcW(hwnd, id, w, l);
    }
    if !matches!(
        id,
        15 | 0x113 | 0x200 | 0x201 | 0x202 | 0x20a | 0x100 | 0x102
    ) {
        return DefWindowProcW(hwnd, id, w, l);
    }
    let mut r = [0; 4];
    GetClientRect(hwnd, &mut r);
    let width = r[2].min(r[3] * W / HEIGHT).max(1);
    let height = (width * HEIGHT / W).max(1);
    let left = (r[2] - width) / 2;
    let top = (r[3] - height) / 2;
    let mut point = [l as i16 as i32, (l >> 16) as i16 as i32];
    if id == 0x20a && ScreenToClient(hwnd, &mut point) == 0 {
        return 0;
    }
    let x = (point[0] - left) * W / width;
    let y = (point[1] - top) * HEIGHT / height;
    let inside =
        (left..left + width).contains(&point[0]) && (top..top + height).contains(&point[1]);
    if id == 0x202 || (id == 0x200 && w & 1 == 0 && GetCapture() == hwnd) {
        let released = APP.with(|cell| {
            let mut a = cell.borrow_mut();
            if a.drag.is_none() {
                return false;
            }
            a.move_orbit(x, y);
            a.end_orbit(id == 0x202 && over_model(x, y));
            true
        });
        if released {
            // ReleaseCapture can synchronously re-enter the window procedure.
            if GetCapture() == hwnd {
                ReleaseCapture();
            }
            InvalidateRect(hwnd, 0, 0);
        }
        return 0;
    }
    if id == 0x201 {
        if APP.with(|cell| cell.borrow_mut().begin_orbit(x, y)) {
            SetCapture(hwnd);
            if GetCapture() != hwnd {
                APP.with(|cell| cell.borrow_mut().end_orbit(false))
            }
            return 0;
        }
        if (824..1048).contains(&x)
            && (440..476).contains(&y)
            && APP.with(|cell| cell.borrow().panel == Panel::Geometry)
        {
            let selected = APP.with(|cell| {
                let a = cell.borrow();
                if a.busy() {
                    return None;
                }
                a.doc()?.current().map(|v| v.color.unwrap_or(WHITE))
            });
            if let Some(color) = selected.and_then(|c| choose_color(hwnd, c)) {
                APP.with(|cell| cell.borrow_mut().color(color));
                InvalidateRect(hwnd, 0, 0);
            }
            return 0;
        }
    }
    APP.with(|cell| {
        let Ok(mut a) = cell.try_borrow_mut() else {
            return;
        };
        match id {
            15 => {
                let mut ps = [0usize; 16];
                let dc = BeginPaint(hwnd, &mut ps);
                let s = Surface::new();
                a.draw(&s);
                SetStretchBltMode(dc, 4);
                let brush = CreateSolidBrush(rgb(PANEL));
                FillRect(dc, &r, brush);
                DeleteObject(brush);
                StretchBlt(
                    dc, left, top, width, height, s.dc, 0, 0, W, HEIGHT, 0x00cc0020,
                );
                EndPaint(hwnd, &ps);
                return;
            }
            0x113 => {
                if !a.poll() {
                    return;
                }
            }
            0x200 => {
                if !a.move_orbit(x, y) {
                    return;
                }
            }
            0x201 if inside => a.click(x, y),
            0x20a if inside => a.wheel(x, y, (w >> 16) as i16 as i32),
            0x100 | 0x102 if a.drag.is_some() => return,
            0x100 => a.key(w),
            0x102 if GetKeyState(17) >= 0 => a.input(w),
            _ => return,
        }
        InvalidateRect(hwnd, 0, 0);
    });
    0
}
fn drain(a: &mut App) -> Result<(), String> {
    for _ in 0..1500 {
        a.poll();
        if a.job.is_none() && !a.pending {
            return if a.error {
                Err(a.status.clone())
            } else {
                Ok(())
            };
        }
        thread::sleep(std::time::Duration::from_millis(20))
    }
    Err("Node timeout".into())
}
#[test]
fn native_edit_save_reopen_export() {
    // All writes go to a temporary project, never the user's drafts.
    let setup = Command::new("node.exe")
        .args([
            "--input-type=module",
            "-e",
            r#"
        import {tempProject,PROBE_BBT} from './tests/support.mjs';
        import {cpSync,readFileSync} from 'node:fs';
        const dir=tempProject('win32',{
          'art/catalog.json': JSON.stringify({
             models:{probe:{kind:'prop',file:'probe.bbt'}},
             layouts:{rig:[{asset:'probe',name:'host',pose:{seconds:.5,joints:{Head:{axis:'z',angles:[0,20]}}}}]},
             animationSets:{set:{layout:'rig',clips:[{name:'Cycle'},{name:'Once',loop:false}]}}
          }),
          'art/probe.bbt': readFileSync(PROBE_BBT)
        });
        cpSync('tools',dir+'/tools',{recursive:true});
        process.stdout.write(dir);
    "#,
        ])
        .output()
        .unwrap();
    assert!(
        setup.status.success(),
        "{}",
        String::from_utf8_lossy(&setup.stderr)
    );
    let root = std::env::current_dir().unwrap();
    let dir = std::path::PathBuf::from(String::from_utf8(setup.stdout).unwrap());
    assert_eq!(
        dir.parent().unwrap().canonicalize().unwrap(),
        std::env::temp_dir().canonicalize().unwrap()
    );
    assert!(dir
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("vhk-win32-"));
    std::env::set_current_dir(&dir).unwrap();
    let result = std::panic::catch_unwind(|| {
        let mut a = App::default();
        a.start(Task::List);
        drain(&mut a).unwrap();
        assert_eq!(a.id(), "probe");
        let (x, y) = (FX + FRAME / 2, FY + FRAME / 2);
        assert!(a.mesh.is_some());
        let initial = a.frame.clone();
        a.wheel(230, 250, 120);
        assert_eq!(a.view, View::default());
        assert!(a.begin_orbit(x, y));
        assert!(a.move_orbit(x + 110, y - 50));
        assert!(a.frame != initial);
        assert!(!a.poll());
        assert!(a.job.is_none());
        a.end_orbit(true);
        assert!(a.job.is_none());
        assert_eq!(a.view.yaw, 90.);
        assert!(a.poll());
        // The outstanding high-quality result must not supersede a newer zoom.
        a.wheel(x, y, 120);
        assert_eq!(a.view.zoom, 1.15);
        drain(&mut a).unwrap();
        assert!(
            a.frame
                == node(
                    &[
                        "preview",
                        "probe",
                        &a.view.arg(),
                        "--selected",
                        &a.doc().unwrap().parts[0].0
                    ],
                    Some("")
                )
                .unwrap()
        );
        a.keystroke(48, true);
        drain(&mut a).unwrap();
        assert!(a.frame == initial);
        assert!(!a.doc().unwrap().dirty());
        assert!(a.begin_orbit(x, y));
        assert!(!a.move_orbit(x + 2, y - 2));
        a.end_orbit(true);
        drain(&mut a).unwrap();
        let d = a.doc().unwrap();
        assert_eq!(d.parts[d.selected].0, "probe/Head/head");
        let baseline = a.frame.clone();
        let old = d.current().unwrap();
        a.click(1010, 235);
        assert_eq!(a.doc().unwrap().current().unwrap().xyz[0], old.xyz[0] + 1);
        a.keystroke(90, true);
        assert!(!a.doc().unwrap().dirty());
        a.keystroke(89, true);
        a.color(0x219fec);
        a.poll();
        a.keystroke(83, true);
        drain(&mut a).unwrap();
        assert!(!a.doc().unwrap().dirty());
        assert!(a.frame != baseline);
        let saved = a.doc().unwrap().tsv();
        assert_eq!(std::fs::read_to_string(&a.path).unwrap(), saved);
        a.keystroke(116, false);
        drain(&mut a).unwrap();
        assert_eq!(a.doc().unwrap().tsv(), saved);
        for i in 0..3 {
            a.click(332 + i * 244, 601);
            drain(&mut a).unwrap();
            assert!(std::fs::metadata(&a.path).unwrap().len() > 0);
        }
        a.click(993, 500);
        assert!(a.doc().unwrap().tsv().is_empty());
        a.keystroke(83, true);
        drain(&mut a).unwrap();
        assert!(!std::path::Path::new(&a.path).exists());
        assert!(!a.doc().unwrap().dirty());

        a.select(a.items.iter().position(|id| id == "set").unwrap());
        drain(&mut a).unwrap();
        a.click(TAB_LEFT + TAB_WIDTH + 35, 28);
        a.click(1000, 460);
        assert!(a.doc().unwrap().tsv().contains("@finish\t"));
        a.keystroke(51, true);
        a.click(1020, 150);
        assert_eq!(a.clip_time().unwrap().0, "Once");
        a.keystroke(35, false);
        a.click(1020, 370);
        let both = a.doc().unwrap().tsv();
        assert!(both.contains("@edit\tOnce\t"));
        assert!(both.contains("@finish\t"));
        a.keystroke(90, true);
        assert!(!a.doc().unwrap().tsv().contains("@edit\t"));
        a.keystroke(89, true);
        assert_eq!(a.doc().unwrap().tsv(), both);
        a.click(757, 223);
        a.keystroke(32, false);
        drain(&mut a).unwrap();
        let before = a.frame.clone();
        assert!(a.frames.is_some());
        a.last_tick = Some(Instant::now() - std::time::Duration::from_secs_f64(0.25));
        a.poll();
        assert_ne!(a.clip_time().unwrap().1, 0.);
        assert!(a.frame != before);
        assert!(a.begin_orbit(x, y));
        assert!(!a.doc().unwrap().timeline.playing());
        a.move_orbit(x + 35, y + 40);
        a.end_orbit(true);
        drain(&mut a).unwrap();
        assert!(a.mesh.is_some());
        assert!(a.frames.is_none());
        a.keystroke(83, true);
        drain(&mut a).unwrap();
        a.keystroke(116, false);
        drain(&mut a).unwrap();
        assert_eq!(a.doc().unwrap().tsv(), both);
        for i in 0..3 {
            a.write(Some(i));
            drain(&mut a).unwrap();
            assert!(std::fs::metadata(&a.path).unwrap().len() > 0);
        }
    });
    std::env::set_current_dir(root).unwrap();
    std::fs::remove_dir_all(dir).unwrap();
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}
fn smoke() -> Result<(), String> {
    let mut app = App::default();
    app.start(Task::List);
    drain(&mut app)?;
    if app.items.is_empty() {
        return Err("Empty catalog".into());
    }
    let initial = app.id();
    app.input(initial.chars().next().unwrap() as usize);
    drain(&mut app)?;
    app.input(27);
    app.key(39);
    drain(&mut app)?;
    if app.frame.len() != 512 * 512 * 4 || app.view != View::preset(1) {
        return Err("Preview failed".into());
    }
    app.click(560, 100);
    drain(&mut app)?;
    if let Some(id) = std::env::args().nth(2) {
        let index = app
            .items
            .iter()
            .position(|key| *key == id)
            .ok_or_else(|| format!("Unknown asset {id}"))?;
        app.select(index);
        drain(&mut app)?;
    }
    let capture = |app: &App, suffix: &str| -> Result<(), String> {
        let s = Surface::new();
        app.draw(&s);
        unsafe {
            GdiFlush();
            let bytes = std::slice::from_raw_parts(s.data, (W * HEIGHT * 4) as usize);
            std::fs::write(format!("out/studio-check{suffix}.bgra"), bytes)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    };
    for (panel, suffix) in ["", "-material", "-animation"].iter().enumerate() {
        app.panel(panel);
        drain(&mut app)?;
        capture(&app, suffix)?;
    }
    app.panel(0);
    drain(&mut app)?;
    if !app.begin_orbit(FX + 220, FY + 220) || !app.move_orbit(FX + 82, FY + 174) {
        return Err("Orbit failed".into());
    }
    capture(&app, "-drag")?;
    app.end_orbit(true);
    drain(&mut app)?;
    capture(&app, "-orbit")?;
    Ok(())
}
fn run(check: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let root = exe
        .ancestors()
        .skip(1)
        .find(|p| p.join("tools/desktop.mjs").is_file() && p.join("voxel.config.json").is_file())
        .ok_or("Не найдена папка Voxel Helper")?;
    std::env::set_current_dir(root).map_err(|e| e.to_string())?;
    unsafe {
        let name = wide("VoxelStudioWindow");
        let module = GetModuleHandleW(0);
        let cl = Class {
            size: std::mem::size_of::<Class>() as u32,
            style: 3,
            proc: window,
            extra: 0,
            win_extra: 0,
            module,
            icon: studio_icon(GetSystemMetrics(11)), // SM_CXICON
            cursor: LoadCursorW(0, 32512),
            brush: 0,
            menu: 0,
            name: name.as_ptr(),
            small_icon: studio_icon(GetSystemMetrics(49)), // SM_CXSMICON
        };
        if RegisterClassExW(&cl) == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let hwnd = CreateWindowExW(
            0,
            name.as_ptr(),
            wide("Voxel Studio").as_ptr(),
            0xcf0000,
            i32::MIN,
            0,
            W + 16,
            HEIGHT + 39,
            0,
            0,
            module,
            0,
        );
        if hwnd == 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        if check {
            let result = smoke();
            DestroyWindow(hwnd);
            return result;
        }
        APP.with(|cell| cell.borrow_mut().start(Task::List));
        SetTimer(hwnd, 1, 50, 0);
        ShowWindow(hwnd, 1);
        let mut msg = Msg::default();
        while GetMessageW(&mut msg, 0, 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    Ok(())
}
fn main() {
    let check = std::env::args().nth(1).as_deref() == Some("--smoke");
    if let Err(e) = run(check) {
        if check {
            eprintln!("{e}");
        } else {
            unsafe {
                MessageBoxW(0, wide(&e).as_ptr(), wide("Voxel Studio").as_ptr(), 16);
            }
        }
        std::process::exit(1)
    }
}
