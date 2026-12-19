use crate::timeline::Timeline;
use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Values {
    pub xyz: [i32; 6],
    pub color: Option<u32>,
    // None inherits the material value from the source rather than overriding it.
    pub finish: [Option<f64>; 6],
}

impl Values {
    fn parse(fields: &[&str]) -> Result<Self, String> {
        let mut xyz = [0; 6];
        for (i, n) in xyz.iter_mut().enumerate() {
            *n = fields[i].parse().map_err(|_| "invalid coordinate")?;
        }
        let color = match fields[6] {
            "-" => None,
            c if c.starts_with('#') && c.len() == 7 => {
                Some(u32::from_str_radix(&c[1..], 16).map_err(|_| "invalid colour")?)
            }
            _ => return Err("invalid colour".into()),
        };
        Ok(Self {
            xyz,
            color,
            finish: [None; 6],
        })
    }
}

type Changes = BTreeMap<usize, Values>;
type Snapshot = (usize, Changes, Timeline);

#[derive(Default)]
pub struct Draft {
    pub parts: Vec<(String, Values)>,
    pub selected: usize,
    pub timeline: Timeline,
    saved_timeline: Timeline,
    limits: BTreeMap<usize, String>,
    saved: Changes,
    changes: Changes,
    past: VecDeque<Snapshot>,
    future: Vec<Snapshot>,
}

impl Draft {
    pub fn parse(data: &[u8]) -> Result<Self, String> {
        let mut doc = Self::default();
        let mut indices = BTreeMap::new();
        for line in std::str::from_utf8(data)
            .map_err(|e| e.to_string())?
            .lines()
        {
            let fields: Vec<_> = line.split('\t').collect();
            match fields[0] {
                "@clip" | "@track" | "@edit" => {
                    doc.timeline.row(&fields)?;
                    continue;
                }
                "@finish" | "@limits" => {
                    let key = fields.get(1).copied().unwrap_or("");
                    let Some(&idx) = indices.get(key) else {
                        return Err(format!("{}: unknown part {key}", fields[0]));
                    };
                    if fields[0] == "@limits" {
                        if fields.len() != 3
                            || !matches!(fields[2], "neon" | "flat")
                            || doc.limits.insert(idx, fields[2].into()).is_some()
                        {
                            return Err(format!("{key}: invalid material limits"));
                        }
                    } else {
                        let value = doc.changes.entry(idx).or_insert(doc.parts[idx].1);
                        if fields.len() != 8 || value.finish != [None; 6] {
                            return Err(format!("{key}: invalid or duplicate finish"));
                        }
                        for (i, s) in fields[2..].iter().enumerate() {
                            if *s == "-" {
                                continue;
                            }
                            let n = s
                                .parse::<f64>()
                                .ok()
                                .filter(|n| (0.0..=1.0).contains(n) && (i != 5 || *n < 1.0))
                                .ok_or_else(|| format!("{key}: invalid finish value {s}"))?;
                            value.finish[i] = Some(n);
                        }
                        if value.finish == [None; 6] {
                            return Err(format!("{key}: empty finish"));
                        }
                    }
                    continue;
                }
                _ => {}
            }
            if !matches!(fields.len(), 8 | 15) || fields[0].is_empty() {
                return Err(format!(
                    "desktop.mjs: invalid part row {}",
                    doc.parts.len() + 1
                ));
            }
            let key = fields[0];
            if indices.insert(key, doc.parts.len()).is_some() {
                return Err(format!("{key}: duplicate part"));
            }
            let parse = |f: &[&str]| Values::parse(f).map_err(|e| format!("{key}: {e}"));
            let original = parse(&fields[1..8])?;
            if fields.len() == 15 {
                let mut value = parse(&fields[8..])?;
                value.color = value.color.or(original.color);
                if value != original {
                    doc.changes.insert(doc.parts.len(), value);
                }
            }
            doc.parts.push((key.into(), original));
        }
        for (&idx, value) in &doc.changes {
            if value
                .finish
                .iter()
                .skip(doc.finish_count(idx))
                .any(Option::is_some)
            {
                return Err(format!(
                    "{}: unsupported material property",
                    doc.parts[idx].0
                ));
            }
        }
        doc.mark_saved();
        Ok(doc)
    }

    pub fn tsv(&self) -> String {
        use std::fmt::Write;
        let mut text = String::new();
        for (&idx, value) in &self.changes {
            let (key, original) = &self.parts[idx];
            text.push_str(key);
            for n in value.xyz {
                write!(text, "\t{n}").unwrap();
            }
            match value.color.filter(|_| value.color != original.color) {
                Some(c) => writeln!(text, "\t#{c:06X}").unwrap(),
                None => text.push_str("\t-\n"),
            }
            if value.finish != [None; 6] {
                write!(text, "@finish\t{key}").unwrap();
                for n in value.finish {
                    match n {
                        Some(x) => write!(text, "\t{x}").unwrap(),
                        None => text.push_str("\t-"),
                    }
                }
                text.push('\n');
            }
        }
        text.push_str(&self.timeline.tsv());
        text
    }

    pub fn finish_count(&self, idx: usize) -> usize {
        match self.limits.get(&idx).map(String::as_str) {
            Some("neon") => 0,
            Some("flat") => 5,
            _ => 6,
        }
    }

    pub fn dirty(&self) -> bool {
        self.saved != self.changes || self.timeline != self.saved_timeline
    }
    pub fn mark_saved(&mut self) {
        self.saved.clone_from(&self.changes);
        self.saved_timeline.clone_from(&self.timeline);
    }
    pub fn count(&self) -> usize {
        self.changes.len() + self.timeline.count()
    }
    pub fn can_undo(&self) -> bool {
        !self.past.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.future.is_empty()
    }
    pub fn current(&self) -> Option<Values> {
        self.changes
            .get(&self.selected)
            .copied()
            .or_else(|| self.parts.get(self.selected).map(|p| p.1))
    }
    pub fn step(&mut self, delta: isize) {
        if !self.parts.is_empty() {
            self.selected =
                (self.selected as isize + delta).rem_euclid(self.parts.len() as isize) as usize;
        }
    }
    pub fn pick(&mut self, key: &str) -> bool {
        if let Some(i) = self.parts.iter().position(|p| p.0 == key) {
            self.selected = i;
            true
        } else {
            false
        }
    }
    fn snapshot(&self) -> Snapshot {
        (self.selected, self.changes.clone(), self.timeline.clone())
    }
    pub fn history(&mut self, redo: bool) -> bool {
        let target = if redo {
            self.future.pop()
        } else {
            self.past.pop_back()
        };
        let Some(target) = target else { return false };
        if redo {
            self.past.push_back(self.snapshot())
        } else {
            self.future.push(self.snapshot())
        }
        (self.selected, self.changes, self.timeline) = target;
        self.timeline.pause();
        true
    }
    fn remember(&mut self, snapshot: Snapshot) {
        if self.past.len() == 64 {
            self.past.pop_front();
        }
        self.past.push_back(snapshot);
        self.future.clear();
    }
    pub fn timeline_click(&mut self, x: i32, y: i32) -> Result<bool, String> {
        let before = self.snapshot();
        let refresh = self.timeline.click(x, y)?;
        if self.timeline != before.2 {
            self.remember(before);
        }
        Ok(refresh)
    }
    pub fn reset_timeline(&mut self) -> Result<bool, String> {
        let before = self.snapshot();
        self.timeline.clear();
        self.timeline.pause();
        if self.timeline == before.2 {
            return Ok(false);
        }
        self.remember(before);
        Ok(true)
    }
    pub fn update(&mut self, value: Option<Values>) -> Result<bool, String> {
        let mut next = self.changes.clone();
        if let Some(v) = value {
            let Some((_, original)) = self.parts.get(self.selected) else {
                return Ok(false);
            };
            if v == *original {
                next.remove(&self.selected);
            } else {
                next.insert(self.selected, v);
            }
        } else {
            next.clear();
        }
        if next == self.changes {
            return Ok(false);
        }
        if next.len() > 128 {
            return Err("В одной модели можно изменить до 128 деталей".into());
        }
        self.remember(self.snapshot());
        self.changes = next;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const PARTS: &[u8] =
        b"a/B/x\t0\t1\t2\t3\t4\t5\t#AABBCC\t7\t1\t2\t3\t4\t5\t-\na/B/y\t0\t0\t0\t1\t1\t1\t-\n";

    #[test]
    fn original_colour_survives_move_and_reload() {
        let mut d = Draft::parse(PARTS).unwrap();
        assert_eq!(d.current().unwrap().color, Some(0xaabbcc));
        assert_eq!(d.tsv(), "a/B/x\t7\t1\t2\t3\t4\t5\t-\n");
        assert!(!d.dirty());
        assert!(d.pick("a/B/y"));
        let mut v = d.current().unwrap();
        v.color = Some(0xff5333);
        d.update(Some(v)).unwrap();
        assert!(d.tsv().ends_with("a/B/y\t0\t0\t0\t1\t1\t1\t#FF5333\n"));
        assert!(d.dirty());
        d.mark_saved();
        d.update(None).unwrap();
        assert!(d.tsv().is_empty());
        assert!(d.history(false));
        assert!(!d.dirty());
        assert!(d.history(true));
        assert!(d.dirty());
    }

    #[test]
    fn history_is_bounded_and_new_edit_drops_redo() {
        let mut d = Draft::parse(PARTS).unwrap();
        d.step(-1);
        assert_eq!(d.selected, 1);
        for n in 1..=80 {
            let mut v = d.current().unwrap();
            v.xyz[0] = n;
            d.update(Some(v)).unwrap();
        }
        for _ in 0..64 {
            assert!(d.history(false));
        }
        assert!(!d.history(false));
        assert_eq!(d.current().unwrap().xyz[0], 16);
        d.update(None).unwrap();
        assert!(!d.can_redo());
        assert!(Draft::parse(b"incomplete\trow").is_err());
    }
}
