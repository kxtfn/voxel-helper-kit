use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Values {
    pub xyz: [i32; 6],
    pub color: Option<u32>,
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
        Ok(Self { xyz, color })
    }
}

type Changes = BTreeMap<usize, Values>;
type Snapshot = (usize, Changes);

#[derive(Default)]
pub struct Draft {
    pub parts: Vec<(String, Values)>,
    pub selected: usize,
    saved: Changes,
    changes: Changes,
    past: VecDeque<Snapshot>,
    future: Vec<Snapshot>,
}

impl Draft {
    pub fn parse(data: &[u8]) -> Result<Self, String> {
        let mut doc = Self::default();
        for line in std::str::from_utf8(data)
            .map_err(|e| e.to_string())?
            .lines()
        {
            let fields: Vec<_> = line.split('\t').collect();
            if !matches!(fields.len(), 8 | 15) || fields[0].is_empty() {
                return Err(format!(
                    "desktop.mjs: invalid part row {}",
                    doc.parts.len() + 1
                ));
            }
            let key = fields[0];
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
        }
        text
    }

    pub fn dirty(&self) -> bool {
        self.saved != self.changes
    }
    pub fn mark_saved(&mut self) {
        self.saved.clone_from(&self.changes);
    }
    pub fn count(&self) -> usize {
        self.changes.len()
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
        (self.selected, self.changes.clone())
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
        (self.selected, self.changes) = target;
        true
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
        if self.past.len() == 64 {
            self.past.pop_front();
        }
        self.past.push_back(self.snapshot());
        self.future.clear();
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
