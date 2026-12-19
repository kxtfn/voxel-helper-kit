use crate::{Surface, ACCENT, MUTED, PANEL, WHITE};
use std::collections::BTreeMap;
use std::fmt::Write;
use std::sync::Arc;

#[derive(Clone, PartialEq)]
struct Keys {
    times: Vec<f64>,
    values: Vec<f64>,
}

impl Keys {
    fn parse(times: &str, values: &str, width: usize) -> Result<Self, String> {
        fn numbers(s: &str) -> Result<Vec<f64>, String> {
            s.split(',')
                .map(|v| {
                    v.parse::<f64>()
                        .ok()
                        .filter(|n| (*n as f32).is_finite())
                        .ok_or_else(|| format!("Некорректное число ключа {v}"))
                })
                .collect()
        }
        let k = Self {
            times: numbers(times)?,
            values: numbers(values)?,
        };
        if k.times.len() < 2
            || k.times[0] != 0.0
            || k.values.len() != width * k.times.len()
            || !k.ordered()
        {
            return Err("Некорректные данные дорожки".into());
        }
        Ok(k)
    }
    fn ordered(&self) -> bool {
        self.times.windows(2).all(|p| (p[0] as f32) < (p[1] as f32))
    }
    fn duration(&self) -> f64 {
        *self.times.last().unwrap()
    }
    fn nearest(&self, t: f64) -> usize {
        let i = self.times.partition_point(|&v| v < t);
        if i == self.times.len() || (i > 0 && t - self.times[i - 1] < self.times[i] - t) {
            i - 1
        } else {
            i
        }
    }
    fn valid_angle_steps(&self) -> bool {
        self.values.windows(2).all(|a| (a[1] - a[0]).abs() <= 180.0)
    }
}

#[derive(Clone)]
struct Track {
    index: usize,
    group: String,
    width: usize,
    original: Arc<Keys>,
}

#[derive(Clone)]
struct Clip {
    name: String,
    looping: bool,
    tracks: Vec<Track>,
}

// Snapshots share the immutable catalog and copy only modified key arrays.
#[derive(Clone, Default)]
pub struct Timeline {
    clips: Arc<Vec<Clip>>,
    edits: BTreeMap<(usize, usize), Arc<Keys>>,
    clip: usize,
    track: usize,
    axis: usize,
    cursor: f64,
    playing: bool,
}

// Moving the playhead never creates history or dirties a document.
impl PartialEq for Timeline {
    fn eq(&self, other: &Self) -> bool {
        self.edits == other.edits
    }
}

impl Timeline {
    pub fn row(&mut self, f: &[&str]) -> Result<(), String> {
        let index = |s: &str| {
            s.parse::<usize>()
                .map_err(|_| format!("Неверный индекс дорожки {s}"))
        };
        match f {
            ["@clip", name, mode]
                if !name.is_empty()
                    && matches!(*mode, "0" | "1")
                    && !self.clips.iter().any(|c| c.name == *name) =>
            {
                Arc::make_mut(&mut self.clips).push(Clip {
                    name: name.to_string(),
                    looping: *mode == "1",
                    tracks: Vec::new(),
                });
            }
            ["@track", name, i, group, kind, times, values] => {
                let clip = Arc::make_mut(&mut self.clips)
                    .iter_mut()
                    .find(|c| c.name == *name)
                    .ok_or_else(|| format!("Клип {name} не найден"))?;
                let width = match *kind {
                    "degrees" => 1,
                    "deltas" => 3,
                    _ => return Err(format!("{name}: неизвестный канал {kind}")),
                };
                let index = index(i)?;
                if clip.tracks.iter().any(|t| t.index == index) {
                    return Err(format!("{name}: повтор дорожки {index}"));
                }
                let original = Arc::new(Keys::parse(times, values, width)?);
                clip.tracks.push(Track {
                    index,
                    group: group.to_string(),
                    width,
                    original,
                });
            }
            ["@edit", name, i, times, values] => {
                let c = self
                    .clips
                    .iter()
                    .position(|c| c.name == *name)
                    .ok_or_else(|| format!("Клип {name} не найден"))?;
                let idx = index(i)?;
                let k = self.clips[c]
                    .tracks
                    .iter()
                    .position(|t| t.index == idx)
                    .ok_or_else(|| format!("{name}: дорожка {idx} не найдена"))?;
                let keys = Keys::parse(times, values, self.clips[c].tracks[k].width)?;
                self.set(c, k, keys);
            }
            _ => return Err("Некорректная запись анимации".into()),
        }
        Ok(())
    }

    pub fn tsv(&self) -> String {
        fn numbers(s: &mut String, v: &[f64]) {
            for (i, n) in v.iter().enumerate() {
                if i != 0 {
                    s.push(',')
                }
                write!(s, "{n}").unwrap();
            }
        }
        let mut text = String::new();
        for (&(c, k), keys) in &self.edits {
            let clip = &self.clips[c];
            write!(text, "@edit\t{}\t{}\t", clip.name, clip.tracks[k].index).unwrap();
            numbers(&mut text, &keys.times);
            text.push('\t');
            numbers(&mut text, &keys.values);
            text.push('\n');
        }
        text
    }

    pub fn count(&self) -> usize {
        self.edits.len()
    }
    pub fn clear(&mut self) {
        self.edits.clear();
        self.cursor = 0.0;
        self.pause();
    }
    fn keys(&self, track: usize) -> &Keys {
        self.edits
            .get(&(self.clip, track))
            .unwrap_or(&self.clips[self.clip].tracks[track].original)
    }
    fn set(&mut self, c: usize, k: usize, keys: Keys) {
        if keys == *self.clips[c].tracks[k].original {
            self.edits.remove(&(c, k));
        } else {
            self.edits.insert((c, k), Arc::new(keys));
        }
    }
    fn active(&self) -> Option<&Clip> {
        self.clips.get(self.clip).filter(|c| !c.tracks.is_empty())
    }
    pub fn preview(&self) -> Option<(String, f64)> {
        self.active().map(|c| (c.name.clone(), self.cursor))
    }
    pub fn playback(&self) -> Option<(f64, bool)> {
        self.active()
            .map(|c| (self.keys(self.track).duration(), c.looping))
    }
    pub fn pause(&mut self) {
        self.playing = false;
    }
    pub fn playing(&self) -> bool {
        self.playing
    }
    pub fn toggle(&mut self) -> bool {
        let Some((end, _)) = self.playback() else {
            return false;
        };
        self.playing = !self.playing;
        if self.playing && self.cursor >= end {
            self.cursor = 0.0
        }
        true
    }
    pub fn tick(&mut self, seconds: f64) -> bool {
        if !self.playing || seconds <= 0.0 || !seconds.is_finite() {
            return false;
        }
        let Some((end, looping)) = self.playback() else {
            return false;
        };
        self.cursor += seconds;
        if self.cursor >= end {
            if looping {
                self.cursor %= end;
            } else {
                self.cursor = end;
                self.pause();
            }
        }
        true
    }
    pub fn step(&mut self, delta: isize) -> bool {
        if self.active().is_none() {
            return false;
        }
        self.pause();
        let k = self.keys(self.track);
        let mut i = k.nearest(self.cursor);
        if delta > 0 && k.times[i] <= self.cursor {
            i = (i + 1) % k.times.len()
        }
        if delta < 0 && k.times[i] >= self.cursor {
            i = (i + k.times.len() - 1) % k.times.len()
        }
        self.cursor = k.times[i];
        true
    }

    fn duration_shift(&mut self, sign: f64) -> Result<(), String> {
        let old = self.keys(self.track).duration();
        let end = old + sign * 0.05;
        if end <= 0.0 || !(end as f32).is_finite() {
            return Err("Слишком короткий клип".into());
        }
        let mut updates = Vec::new();
        for idx in 0..self.clips[self.clip].tracks.len() {
            let mut k = self.keys(idx).clone();
            let scale = end / k.duration();
            for t in &mut k.times {
                *t *= scale
            }
            *k.times.last_mut().unwrap() = end;
            if !k.ordered() {
                return Err("После изменения длительности ключи совпадут".into());
            }
            updates.push(k);
        }
        for (i, k) in updates.into_iter().enumerate() {
            self.set(self.clip, i, k)
        }
        self.cursor = (self.cursor * end / old).min(end);
        Ok(())
    }

    fn edit(&mut self, op: Edit) -> Result<(), String> {
        let mut k = self.keys(self.track).clone();
        let clip = &self.clips[self.clip];
        let w = clip.tracks[self.track].width;
        let mut i = k.nearest(self.cursor);
        let last = k.times.len() - 1;
        match op {
            Edit::Value(sign) => {
                let amount = if w == 1 { 5.0 } else { 0.1 };
                let value = k.values[i * w + self.axis];
                let next = value + sign * amount;
                if !(next as f32).is_finite() || (w == 1 && next.abs() > 180.0) {
                    return Err("Значение вне допустимого диапазона".into());
                }
                k.values[i * w + self.axis] = next;
                if clip.looping && (i == 0 || i == last) {
                    k.values[(last - i) * w + self.axis] = next;
                }
            }
            Edit::Move(sign) => {
                if i == 0 || i == last {
                    return Ok(());
                }
                let gap = if sign < 0.0 {
                    k.times[i] - k.times[i - 1]
                } else {
                    k.times[i + 1] - k.times[i]
                };
                k.times[i] += sign * 0.01_f64.min(gap / 2.0);
            }
            Edit::Insert => {
                let mut t = self.cursor;
                if (k.times[i] as f32) == (t as f32) {
                    let l = i.min(last - 1);
                    t = (k.times[l] + k.times[l + 1]) * 0.5;
                }
                i = k.times.partition_point(|&v| v < t);
                if i == 0 || i > last {
                    return Err("Нет места между ключами".into());
                }
                let u = (t - k.times[i - 1]) / (k.times[i] - k.times[i - 1]);
                let values = (0..w)
                    .map(|a| k.values[(i - 1) * w + a] * (1.0 - u) + k.values[i * w + a] * u)
                    .collect::<Vec<_>>();
                k.times.insert(i, t);
                k.values.splice(i * w..i * w, values);
            }
            Edit::Delete => {
                if i == 0 || i == last {
                    return Ok(());
                }
                k.times.remove(i);
                k.values.drain(i * w..(i + 1) * w);
                i -= 1;
            }
        }
        if !k.ordered() {
            return Err("Слишком близкие ключи".into());
        }
        if w == 1 && !k.valid_angle_steps() {
            return Err("Поворот между ключами превышает 180°".into());
        }
        self.cursor = k.times[i];
        self.set(self.clip, self.track, k);
        Ok(())
    }

    pub fn click(&mut self, x: i32, y: i32) -> Result<bool, String> {
        if self.active().is_none()
            || !(752..1048).contains(&x)
            || !(144..477).contains(&y)
            || (y - 144) % 37 >= 31
        {
            return Ok(false);
        }
        let row = (y - 144) / 37;
        let dir = if x < 796 {
            -1
        } else if x >= 1004 {
            1
        } else {
            0
        };
        if row == 1 && x < 851 {
            return Ok(self.toggle());
        }
        self.pause();
        match row {
            0 if dir != 0 => {
                self.clip =
                    (self.clip as isize + dir).rem_euclid(self.clips.len() as isize) as usize;
                self.track = 0;
                self.axis = 0;
                self.cursor = 0.0;
            }
            1 if x >= 958 => self.duration_shift(if x < 1004 { -1.0 } else { 1.0 })?,
            2 => {
                self.cursor =
                    ((x - 757) as f64 / 285.0).clamp(0.0, 1.0) * self.keys(self.track).duration()
            }
            3 if dir != 0 => {
                self.track = (self.track as isize + dir)
                    .rem_euclid(self.clips[self.clip].tracks.len() as isize)
                    as usize;
                self.axis = 0;
            }
            4 if dir != 0 => return Ok(self.step(dir)),
            5 if dir != 0 => self.edit(Edit::Move(dir as f64))?,
            6 if dir != 0 => self.edit(Edit::Value(dir as f64))?,
            6 if self.clips[self.clip].tracks[self.track].width == 3 => {
                self.axis = (self.axis + 1) % 3
            }
            7 => self.edit(if x < 900 { Edit::Insert } else { Edit::Delete })?,
            8 if x >= 898 => {
                self.edits.retain(|&(c, _), _| c != self.clip);
                self.cursor = 0.0;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub fn draw(&self, s: &Surface, busy: bool) {
        let Some(clip) = self.active() else {
            s.label(
                "В этой записи нет клипов",
                752,
                278,
                296,
                36,
                16,
                MUTED,
                false,
                true,
            );
            return;
        };
        let row = |i: i32| 144 + i * 37;
        let k = self.keys(self.track);
        let i = k.nearest(self.cursor);
        let tr = &clip.tracks[self.track];
        let inner = i > 0 && i + 1 < k.times.len();
        let button = |title: &str, x: i32, r: i32, w: i32, active: bool, hot: bool| {
            let on = active && !busy;
            s.rect(
                x,
                row(r),
                w,
                31,
                if !on {
                    0x1c2430
                } else if hot {
                    ACCENT
                } else {
                    0x293547
                },
            );
            s.label(
                title,
                x,
                row(r),
                w,
                31,
                15,
                if !on {
                    0x8291a6
                } else if hot {
                    PANEL
                } else {
                    WHITE
                },
                true,
                true,
            );
        };
        let choice = |title: &str, r: i32, active: bool, arrows: bool| {
            button(if arrows { "←" } else { "−" }, 752, r, 44, active, false);
            button(if arrows { "→" } else { "+" }, 1004, r, 44, active, false);
            s.label(
                title,
                798,
                row(r),
                204,
                31,
                15,
                if r == 0 { ACCENT } else { WHITE },
                true,
                true,
            );
        };
        choice(
            &format!("{}  {}/{}", clip.name, self.clip + 1, self.clips.len()),
            0,
            self.clips.len() > 1,
            true,
        );
        button(
            if self.playing {
                "Пауза"
            } else {
                "Пуск"
            },
            752,
            1,
            99,
            true,
            true,
        );
        s.label(
            &format!("{:.3} с", k.duration()),
            851,
            row(1),
            107,
            31,
            16,
            WHITE,
            true,
            true,
        );
        button("−", 958, 1, 43, k.duration() > 0.05, false);
        button("+", 1004, 1, 44, true, false);
        let xpos = |t: f64| 757 + (285.0 * t / k.duration()).round() as i32;
        s.rect(752, row(2), 296, 31, 0x1c2430);
        s.rect(757, row(2) + 15, 286, 2, 0x546a85);
        for &t in &k.times {
            s.rect(xpos(t), row(2) + 10, 1, 12, MUTED);
        }
        s.rect(xpos(k.times[i]) - 2, row(2) + 8, 5, 16, WHITE);
        s.rect(xpos(self.cursor) - 1, row(2) + 2, 3, 27, ACCENT);
        choice(
            &format!("{}/{}  {}", self.track + 1, clip.tracks.len(), tr.group),
            3,
            clip.tracks.len() > 1,
            true,
        );
        choice(
            &format!("Ключ  {} / {}", i + 1, k.times.len()),
            4,
            true,
            true,
        );
        choice(&format!("Время  {:.4} с", k.times[i]), 5, inner, false);
        let v = k.values[i * tr.width + self.axis];
        if tr.width == 1 {
            choice(&format!("Поворот  {v:.2}°"), 6, true, false);
        } else {
            button("−", 752, 6, 44, true, false);
            button("+", 1004, 6, 44, true, false);
            button(
                &format!("Сдвиг {}  {v:.3}   ↻", ["X", "Y", "Z"][self.axis]),
                800,
                6,
                200,
                true,
                false,
            );
        }
        button("+ Ключ", 752, 7, 145, true, false);
        button("Удалить ключ", 902, 7, 146, inner, false);
        s.label(
            &format!(
                "{:.3} с  {}",
                self.cursor,
                if clip.looping {
                    "цикл"
                } else {
                    "однокр."
                }
            ),
            752,
            row(8),
            145,
            31,
            15,
            MUTED,
            false,
            false,
        );
        button(
            "Сброс клипа",
            898,
            8,
            150,
            self.edits.keys().any(|&(c, _)| c == self.clip),
            false,
        );
    }
}

enum Edit {
    Value(f64),
    Move(f64),
    Insert,
    Delete,
}

#[cfg(test)]
mod tests {
    use crate::draft::Draft;
    const SOURCE:&str="a/B/x\t0\t1\t2\t3\t4\t5\t#AABBCC\n@clip\tWalk\t1\n@track\tWalk\t0\tLeg\tdegrees\t0,0.5,1\t0,30,0\n@track\tWalk\t1\tLeg\tdeltas\t0,1\t0,0,0,0,0,0\n@clip\tHit\t0\n@track\tHit\t0\tBody\tdegrees\t0,1\t0,180\n";
    fn doc() -> Draft {
        Draft::parse(SOURCE.as_bytes()).unwrap()
    }

    #[test]
    fn unified_history_and_reload() {
        let mut d = doc();
        let mut part = d.current().unwrap();
        part.xyz[0] += 1;
        d.update(Some(part)).unwrap();
        d.timeline_click(1024, 370).unwrap();
        assert!(d.tsv().contains("@edit\tWalk\t0\t0,0.5,1\t5,30,5\n"));
        assert!(d.history(false));
        assert_eq!(d.current(), Some(part));
        assert!(!d.tsv().contains("@edit"));
        assert!(d.history(true));
        d.mark_saved();
        assert!(!d.dirty());
        d.timeline_click(1024, 259).unwrap();
        d.timeline_click(900, 370).unwrap();
        assert!(!d.dirty());
        d.timeline_click(1024, 370).unwrap();
        assert!(d.tsv().contains("0,0.1,0,0,0.1,0"));
        let reloaded = Draft::parse((SOURCE.to_owned() + &d.timeline.tsv()).as_bytes()).unwrap();
        assert_eq!(reloaded.timeline.tsv(), d.timeline.tsv());
        assert!(!reloaded.dirty());
        d.reset_timeline().unwrap();
        assert_eq!(d.timeline.count(), 0);
        assert_eq!(d.current(), Some(part));
        assert!(d.history(false));
        assert_eq!(reloaded.timeline.tsv(), d.timeline.tsv());
    }

    #[test]
    fn time_edits_interpolate_and_retime_every_channel() {
        let mut d = doc();
        d.timeline_click(769, 409).unwrap();
        assert!(d.tsv().contains("0,0.25,0.5,1\t0,15,30,0"));
        d.timeline_click(1030, 333).unwrap();
        assert!(d.tsv().contains("0,0.26,0.5,1"));
        d.timeline_click(975, 409).unwrap();
        assert!(!d.dirty());
        d.timeline_click(1030, 188).unwrap();
        assert_eq!(d.timeline.count(), 2);
        assert!(d.tsv().contains("0,0.525,1.05"));
        assert!(d.tsv().contains("0,1.05"));
        d.timeline_click(948, 452).unwrap();
        assert!(!d.dirty());
    }

    #[test]
    fn playback_scrub_and_angle_guard() {
        let mut d = doc();
        d.timeline.toggle();
        assert!(d.timeline.tick(1.25));
        assert_eq!(d.timeline.preview(), Some(("Walk".into(), 0.25)));
        d.timeline_click(1040, 155).unwrap();
        assert!(!d.timeline.playing());
        d.timeline.toggle();
        d.timeline.tick(1.1);
        assert_eq!(d.timeline.preview(), Some(("Hit".into(), 1.0)));
        assert!(!d.timeline.playing());
        assert!(d.timeline_click(1030, 370).is_err());
        assert!(!d.dirty());
        d.timeline_click(757, 224).unwrap();
        assert_eq!(d.timeline.preview(), Some(("Hit".into(), 0.0)));
        assert!(d.timeline_click(760, 370).is_err());
    }
}
