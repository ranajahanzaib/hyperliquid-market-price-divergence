-- Analytical contract for the processed starter slice.
-- Source candle minute denotes interval start; observed_at is interval end.
CREATE TABLE IF NOT EXISTS basis_observations (
  observed_at TIMESTAMPTZ NOT NULL,
  pair_id VARCHAR NOT NULL,
  asset VARCHAR NOT NULL,
  venue VARCHAR NOT NULL,
  spot_market VARCHAR NOT NULL,
  perpetual_market VARCHAR NOT NULL,
  spot_close DOUBLE NOT NULL CHECK (spot_close > 0),
  perpetual_close DOUBLE NOT NULL CHECK (perpetual_close > 0),
  basis_absolute DOUBLE NOT NULL,
  basis_percent DOUBLE NOT NULL,
  basis_bps DOUBLE NOT NULL,
  spot_candle_base_volume DOUBLE NOT NULL CHECK (spot_candle_base_volume >= 0),
  perpetual_candle_base_volume DOUBLE NOT NULL CHECK (perpetual_candle_base_volume >= 0),
  source_revision VARCHAR NOT NULL,
  alignment_method VARCHAR NOT NULL,
  schema_version INTEGER NOT NULL
);
