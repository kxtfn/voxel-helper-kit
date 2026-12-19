use super::{Draft, Surface, ACCENT, MUTED, PANEL, WHITE};

// Keep this order in sync with @finish in the desktop protocol.
const FIELDS: [&str; 6] = [
    "Металличность",
    "Шероховатость",
    "Непрозрачность",
    "Износ",
    "Детализация",
    "Фаска",
];
const PRESETS: [(&str, [f64; 3]); 3] = [
    ("Матовый", [0.0, 0.9, 1.0]),
    ("Металл", [1.0, 0.25, 1.0]),
    ("Стекло", [0.0, 0.1, 0.35]),
];

pub(super) fn draw(s: &Surface, d: &Draft) {
    let Some(value) = d.current() else { return };
    let count = d.finish_count(d.selected);
    if count == 0 {
        s.label(
            "Светящаяся деталь",
            752,
            302,
            296,
            32,
            17,
            WHITE,
            true,
            true,
        );
        s.label(
            "Для неё доступен только цвет",
            752,
            335,
            296,
            30,
            15,
            MUTED,
            false,
            true,
        );
        return;
    }
    let button = |label: &str, x, y, w, active: bool| {
        s.rect(x, y, w, 31, if active { ACCENT } else { 0x293547 });
        s.label(
            label,
            x,
            y,
            w,
            31,
            15,
            if active { PANEL } else { WHITE },
            true,
            true,
        );
    };
    for (i, label) in FIELDS.iter().enumerate() {
        let y = 221 + i as i32 * 36;
        s.label(label, 752, y, 128, 31, 15, MUTED, false, false);
        if i >= count {
            s.label("Недоступно", 880, y, 168, 31, 15, MUTED, false, true);
            continue;
        }
        let field = value.finish[i];
        button("−", 880, y, 36, false);
        let text = field
            .map(|x| format!("{:.0}%", x * 100.0))
            .unwrap_or_else(|| "Авто".into());
        button(&text, 920, y, 88, field.is_some());
        button("+", 1012, y, 36, false);
    }
    for (i, (title, params)) in PRESETS.iter().enumerate() {
        let active = value.finish[..3] == params.map(Some);
        button(title, 752 + 100 * i as i32, 444, 96, active);
    }
}

pub(super) fn reset(d: &mut Draft) -> Result<bool, String> {
    let Some(mut value) = d.current() else {
        return Ok(false);
    };
    value.finish = [None; 6];
    d.update(Some(value))
}

pub(super) fn click(d: &mut Draft, x: i32, y: i32) -> Result<bool, String> {
    let Some(mut value) = d.current() else {
        return Ok(false);
    };
    let count = d.finish_count(d.selected);
    if count == 0 || !(752..1048).contains(&x) {
        return Ok(false);
    }
    if (444..475).contains(&y) && (x - 752) % 100 < 96 {
        let (_, params) = PRESETS[((x - 752) / 100) as usize];
        for (f, n) in value.finish.iter_mut().zip(params) {
            *f = Some(n);
        }
    } else if (221..437).contains(&y) && (y - 221) % 36 < 31 {
        let i = ((y - 221) / 36) as usize;
        if i >= count {
            return Ok(false);
        }
        let f = &mut value.finish[i];
        // A click on a percentage restores inheritance for just that channel.
        // From Auto, minus starts at the top and plus starts at the bottom.
        let max = if i == 5 { 99 } else { 100 };
        let current = f.map(|n| (n * 100.0).round() as i32);
        *f = match x {
            880..=915 => Some((current.unwrap_or(max + 5) - 5).max(0) as f64 / 100.0),
            920..=1007 => None,
            1012..=1047 => Some((current.unwrap_or(-5) + 5).min(max) as f64 / 100.0),
            _ => return Ok(false),
        };
    } else {
        return Ok(false);
    }
    d.update(Some(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    const BASE: &str = "a/B/x\t0\t1\t2\t3\t4\t5\t#AABBCC";

    #[test]
    fn material_and_geometry_round_trip_independently() {
        let row = format!("{BASE}\t8\t1\t2\t3\t4\t5\t-\n");
        let mut d = Draft::parse(row.as_bytes()).unwrap();
        let geometry = d.tsv();
        assert!(click(&mut d, 1000, 460).unwrap());
        assert_eq!(
            d.tsv(),
            format!("{geometry}@finish\ta/B/x\t0\t0.1\t0.35\t-\t-\t-\n")
        );
        assert!(click(&mut d, 952, 299).unwrap());
        assert!(click(&mut d, 1030, 408).unwrap());
        assert_eq!(d.count(), 1);
        let saved = format!("{row}@finish\ta/B/x\t0\t0.1\t-\t-\t-\t0\n");
        let mut restored = Draft::parse(saved.as_bytes()).unwrap();
        assert_eq!(restored.tsv(), d.tsv());
        assert!(!restored.dirty());
        assert!(reset(&mut restored).unwrap());
        assert_eq!(restored.tsv(), geometry);
        assert!(restored.history(false));
        assert_eq!(restored.tsv(), d.tsv());
        assert!(!restored.dirty());
        assert!(restored.history(true));
        assert!(restored.dirty());
    }

    #[test]
    fn material_limits_apply_to_clicks_and_saved_rows() {
        for kind in ["neon", "flat"] {
            let rows = format!("{BASE}\n@limits\ta/B/x\t{kind}\n");
            let mut d = Draft::parse(rows.as_bytes()).unwrap();
            assert!(!click(&mut d, 1030, 405).unwrap());
            assert_eq!(click(&mut d, 900, 450).unwrap(), kind == "flat");
            let invalid = format!("{rows}@finish\ta/B/x\t-\t-\t-\t-\t-\t0.2\n");
            assert!(Draft::parse(invalid.as_bytes()).is_err());
        }
        for invalid in ["NaN", "-0.1", "1", "1.1", "-"] {
            let row = format!("{BASE}\n@finish\ta/B/x\t-\t-\t-\t-\t-\t{invalid}\n");
            assert!(Draft::parse(row.as_bytes()).is_err());
        }
    }
}
