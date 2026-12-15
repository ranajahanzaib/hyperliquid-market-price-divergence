# Browser-test data

These compact fixtures contain real processed observations from the seven-day starter snapshot of the [Hydromancer Hyperliquid Reservoir](https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir), revision `6b40203b4363771c26d4b1ecfda7dca92263e3d4`, licensed CC BY 4.0. The rows cover PURR/USDC on 2025-11-18 from 08:45 through 10:30 UTC and are used only to make browser tests deterministic. They are not synthetic observations.

To refresh them, run `make ingest-starter` and select the same pair and UTC interval from `data/processed/basis.json` and `data/processed/fills.json`.
