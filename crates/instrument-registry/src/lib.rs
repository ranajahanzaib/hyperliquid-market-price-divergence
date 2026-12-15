use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::{fs::File, path::Path};

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, Eq)]
pub struct Pair {
    pub id: String,
    pub asset: String,
    pub spot: String,
    pub perp: String,
    pub venue: String,
    pub quote: String,
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct Registry {
    pub pairs: Vec<Pair>,
}

pub fn load_registry(path: impl AsRef<Path>) -> Result<Registry> {
    let path_ref = path.as_ref();
    let file = File::open(path_ref).with_context(|| format!("open {}", path_ref.display()))?;
    serde_json::from_reader(file).with_context(|| format!("parse {}", path_ref.display()))
}

pub fn eligible_starter_pairs(registry: Registry) -> Result<Vec<Pair>> {
    let pairs: Vec<Pair> = registry
        .pairs
        .into_iter()
        .filter(|p| p.status == "accepted" && p.venue == "hyperliquid" && p.quote == "USDC")
        .collect();
    if pairs.is_empty() {
        bail!("No eligible mappings in instrument registry");
    }
    Ok(pairs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_only_accepted_hyperliquid_usdc_pairs() {
        let registry = Registry {
            pairs: vec![
                Pair {
                    id: "hype-@107-hyperliquid".into(),
                    asset: "HYPE".into(),
                    spot: "@107".into(),
                    perp: "HYPE".into(),
                    venue: "hyperliquid".into(),
                    quote: "USDC".into(),
                    status: "accepted".into(),
                },
                Pair {
                    id: "trump-@9-hyperliquid".into(),
                    asset: "TRUMP".into(),
                    spot: "@9".into(),
                    perp: "TRUMP".into(),
                    venue: "hyperliquid".into(),
                    quote: "USDC".into(),
                    status: "unresolved".into(),
                },
                Pair {
                    id: "other-venue".into(),
                    asset: "BTC".into(),
                    spot: "BTC/USDC".into(),
                    perp: "BTC".into(),
                    venue: "hip3".into(),
                    quote: "USDC".into(),
                    status: "accepted".into(),
                },
                Pair {
                    id: "unresolved-multiplier".into(),
                    asset: "ASSETX".into(),
                    spot: "ASSETX/USDC".into(),
                    perp: "1000ASSETX".into(),
                    venue: "hyperliquid".into(),
                    quote: "USDC".into(),
                    status: "unresolved".into(),
                },
                Pair {
                    id: "different-quote".into(),
                    asset: "TOKEN".into(),
                    spot: "TOKEN/USD".into(),
                    perp: "TOKEN".into(),
                    venue: "hyperliquid".into(),
                    quote: "USD".into(),
                    status: "accepted".into(),
                },
                Pair {
                    id: "ambiguous-mapping".into(),
                    asset: "UNKNOWN".into(),
                    spot: "@999".into(),
                    perp: "UNKNOWN".into(),
                    venue: "hyperliquid".into(),
                    quote: "USDC".into(),
                    status: "unresolved".into(),
                },
            ],
        };
        let eligible = eligible_starter_pairs(registry).unwrap();
        assert_eq!(eligible.len(), 1);
        assert_eq!(eligible[0].id, "hype-@107-hyperliquid");
    }

    #[test]
    fn refuses_to_infer_contract_multipliers_or_convert_quote_assets() {
        let registry = Registry {
            pairs: vec![
                Pair {
                    id: "scaled-contract".into(),
                    asset: "ASSETX".into(),
                    spot: "ASSETX/USDC".into(),
                    perp: "1000ASSETX".into(),
                    venue: "hyperliquid".into(),
                    quote: "USDC".into(),
                    status: "unresolved".into(),
                },
                Pair {
                    id: "non-usdc-quote".into(),
                    asset: "TOKEN".into(),
                    spot: "TOKEN/USD".into(),
                    perp: "TOKEN".into(),
                    venue: "hyperliquid".into(),
                    quote: "USD".into(),
                    status: "accepted".into(),
                },
            ],
        };
        assert!(eligible_starter_pairs(registry).is_err());
    }
}
