#![windows_subsystem = "windows"]
// Win32 desktop client. No HTML renderer, network service or external crates.
use std::{
    cell::RefCell,
    os::windows::process::CommandExt,
    process::Command,
    sync::mpsc::{channel, Receiver},
    thread,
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
#[repr(C)]
struct Class {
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
    fn RegisterClassW(class: *const Class) -> u16;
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
    fn BeginPaint(hwnd: H, ps: *mut [usize; 16]) -> H;
    fn EndPaint(hwnd: H, ps: *const [usize; 16]) -> i32;
    fn FillRect(dc: H, r: *const Rect, b: H) -> i32;
    fn DrawTextW(dc: H, s: *const u16, n: i32, r: *mut Rect, flags: u32) -> i32;
    fn MessageBoxW(hwnd: H, msg: *const u16, title: *const u16, flags: u32) -> i32;
    fn ShowWindow(hwnd: H, mode: i32) -> i32;
    fn DestroyWindow(hwnd: H) -> i32;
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

fn node(args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("node.exe")
        .arg("tools/desktop.mjs")
        .args(args)
        .creation_flags(0x08000000)
        .output()
        .map_err(|e| format!("Node.js: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    if args[0] == "preview" && out.stdout.len() != 512 * 512 * 4 {
        return Err("Некорректный размер кадра".into());
    }
    Ok(out.stdout)
}
type Job = Receiver<Result<Vec<u8>, String>>;
#[derive(Clone, PartialEq, Debug)]
enum Task {
    List,
    Preview(String, usize),
    Export(String, usize),
}
impl Task {
    fn run(&self) -> Result<Vec<u8>, String> {
        match self {
            Self::List => node(&["list"]),
            Self::Preview(id, v) => node(&["preview", id, VIEWS[*v]]),
            Self::Export(id, i) => node(&[EXPORT[*i], id]),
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
    view: usize,
    frame: Vec<u8>,
    job: Option<(Task, Job)>,
    pending: bool,
    status: String,
    error: bool,
    path: String,
}
impl App {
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
        self.selected = n.min(self.items.len().saturating_sub(1));
        self.offset = self
            .offset
            .min(self.selected)
            .max((self.selected + 1).saturating_sub(ROWS));
        self.frame.clear();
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
            if !matches!(&task,Task::Preview(id,v) if *id!=self.id()||*v!=self.view) {
                match result {
                    Err(msg) => {
                        self.error = true;
                        self.status = msg;
                    }
                    Ok(data) => match task {
                        Task::List => {
                            self.all = String::from_utf8_lossy(&data)
                                .lines()
                                .filter(|s| !s.is_empty())
                                .map(String::from)
                                .collect();
                            self.refresh();
                        }
                        Task::Preview(..) => {
                            self.frame = data;
                            self.pending = false;
                        }
                        Task::Export(..) => {
                            self.path = String::from_utf8_lossy(&data)
                                .lines()
                                .next()
                                .unwrap_or("")
                                .into();
                            self.status = format!("Сохранено   {}", self.path);
                        }
                    },
                }
            }
        }
        if self.pending {
            self.pending = false;
            self.start(Task::Preview(self.id(), self.view));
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
        if (14..266).contains(&x) && (162..610).contains(&y) {
            let i = self.offset + ((y - 162) / 32) as usize;
            if i < self.items.len() {
                self.select(i)
            }
        } else if (544..1048).contains(&x) && (85..121).contains(&y) {
            self.view = ((x - 544) / 126) as usize;
            self.select(self.selected)
        } else if (316..1048).contains(&x)
            && (583..627).contains(&y)
            && self.job.is_none()
            && !self.pending
            && !self.items.is_empty()
        {
            self.start(Task::Export(self.id(), ((x - 316) / 244) as usize))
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
        match k {
            38 | 40 => {
                self.select(
                    self.selected
                        .saturating_add_signed(if k == 38 { -1 } else { 1 }),
                )
            }
            37 | 39 => {
                self.view = (self.view + if k == 37 { 3 } else { 1 }) % 4;
                self.select(self.selected)
            }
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
    fn draw(&self, s: &Surface) {
        s.rect(0, 0, W, HEIGHT, BG);
        s.rect(0, 0, 280, HEIGHT, PANEL);
        s.rect(0, 0, W, 64, PANEL);
        s.rect(0, 64, W, 1, 0x293345);
        for (x, y, c) in [
            (25, 22, ACCENT),
            (37, 22, 0x35b9be),
            (25, 34, 0x35b9be),
            (37, 34, 0x477f99),
        ] {
            s.rect(x, y, 10, 10, c)
        }
        s.label("Voxel Studio", 61, 0, 210, 64, 23, WHITE, true, false);
        s.label("ПРОСМОТР", 315, 0, 200, 64, 14, ACCENT, true, false);
        s.rect(316, 62, 81, 3, ACCENT);
        s.label(
            "←  →   Ракурс          ↑  ↓   Выбор модели",
            686,
            0,
            364,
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
            s.label(
                id,
                28,
                y,
                224,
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
                if i == self.view { 0x204342 } else { 0x222c3b },
            );
            s.label(
                name,
                x,
                85,
                122,
                36,
                15,
                if i == self.view { ACCENT } else { MUTED },
                true,
                true,
            );
        }
        if self.frame.len() == 512 * 512 * 4 {
            unsafe {
                SetStretchBltMode(s.dc, 4);
                StretchDIBits(
                    s.dc,
                    462,
                    132,
                    440,
                    440,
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
            s.label(text, 280, 310, 800, 60, 20, MUTED, false, true);
        }
        for (i, label) in ["Экспорт GLB", "Экспорт Unity", "Экспорт Roblox"]
            .iter()
            .enumerate()
        {
            let x = 316 + i as i32 * 244;
            let disabled = self.job.is_some() || self.pending || self.items.is_empty();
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
        let text = match &self.job {
            Some((Task::List, _)) => "Чтение каталога…",
            Some((Task::Export(..), _)) => "Экспорт…",
            Some(_) => "Построение кадра…",
            None if self.status.is_empty() => {
                "Готово     ·     Начните вводить имя для поиска. Esc сбрасывает фильтр."
            }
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
    if id == 2 {
        PostQuitMessage(0);
        return 0;
    }
    if id == 20 {
        return 1;
    }
    if !matches!(id, 15 | 0x113 | 0x201 | 0x20a | 0x100 | 0x102) {
        return DefWindowProcW(hwnd, id, w, l);
    }
    let mut r = [0; 4];
    GetClientRect(hwnd, &mut r);
    let width = r[2].min(r[3] * W / HEIGHT).max(1);
    let height = (width * HEIGHT / W).max(1);
    let left = (r[2] - width) / 2;
    let top = (r[3] - height) / 2;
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
            0x201 => {
                let x = l as i16 as i32 - left;
                let y = (l >> 16) as i16 as i32 - top;
                if (0..width).contains(&x) && (0..height).contains(&y) {
                    a.click(x * W / width, y * HEIGHT / height);
                }
            }
            0x20a => a.scroll(if ((w >> 16) as i16) > 0 { -4 } else { 4 }),
            0x100 => a.key(w),
            0x102 => a.input(w),
            _ => return,
        }
        InvalidateRect(hwnd, 0, 0);
    });
    0
}
fn smoke() -> Result<(), String> {
    let mut app = App::default();
    app.start(Task::List);
    let drain = |a: &mut App| -> Result<(), String> {
        for _ in 0..1500 {
            a.poll();
            if a.job.is_none() {
                return if a.error {
                    Err(a.status.clone())
                } else {
                    Ok(())
                };
            }
            thread::sleep(std::time::Duration::from_millis(20))
        }
        Err("Node timeout".into())
    };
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
    if app.frame.len() != 512 * 512 * 4 || app.view != 1 {
        return Err("Preview failed".into());
    }
    app.click(560, 100);
    drain(&mut app)?;
    let s = Surface::new();
    app.draw(&s);
    unsafe {
        GdiFlush();
        let bytes = std::slice::from_raw_parts(s.data, (W * HEIGHT * 4) as usize);
        std::fs::write("out/studio-check.bgra", bytes).map_err(|e| e.to_string())?;
    }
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
            style: 3,
            proc: window,
            extra: 0,
            win_extra: 0,
            module,
            icon: 0,
            cursor: LoadCursorW(0, 32512),
            brush: 0,
            menu: 0,
            name: name.as_ptr(),
        };
        if RegisterClassW(&cl) == 0 {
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
