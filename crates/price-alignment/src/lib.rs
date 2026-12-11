use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct Candle {
    pub close: f64,
    pub volume: f64,
}

pub type AlignedCandles = HashMap<(String, String), (Option<Candle>, Option<Candle>)>;

pub fn insert_aligned_leg(
    aligned: &mut AlignedCandles,
    pair_id: &str,
    minute: &str,
    is_spot: bool,
    candle: Candle,
) -> bool {
    let entry = aligned
        .entry((pair_id.to_string(), minute.to_string()))
        .or_insert((None, None));
    let slot = if is_spot { &mut entry.0 } else { &mut entry.1 };
    if slot.is_some() {
        false
    } else {
        *slot = Some(candle);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_first_leg_and_flags_duplicate() {
        let mut aligned = AlignedCandles::new();
        assert!(insert_aligned_leg(
            &mut aligned,
            "pair-1",
            "2025-11-18T00:01:00Z",
            true,
            Candle {
                close: 100.0,
                volume: 5.0,
            },
        ));
        assert!(!insert_aligned_leg(
            &mut aligned,
            "pair-1",
            "2025-11-18T00:01:00Z",
            true,
            Candle {
                close: 101.0,
                volume: 6.0,
            },
        ));
        assert_eq!(
            aligned
                .get(&("pair-1".into(), "2025-11-18T00:01:00Z".into()))
                .unwrap()
                .0
                .as_ref()
                .unwrap()
                .close,
            100.0
        );
    }
}
