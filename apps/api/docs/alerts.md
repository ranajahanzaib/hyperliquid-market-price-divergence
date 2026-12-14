# Alerts and local preferences

The API stores alert rules, replay runs, occurrences, watchlists, watchlist items, and preferences in SQLite. Set `ALERT_DB_PATH` to choose the database file; the default for `make api` is `data/alerts.sqlite`. Docker Compose persists it in the `alert-store` volume.

## Alert rules

`GET /api/v1/alerts` lists rules. `GET /api/v1/alerts/{id}`, `POST /api/v1/alerts`, `PATCH /api/v1/alerts/{id}`, and `DELETE /api/v1/alerts/{id}` provide rule read and write operations. A rule body uses these fields:

```json
{
  "name": "HYPE basis threshold",
  "pair_id": "hype-@107-hyperliquid",
  "condition": "absolute_basis_threshold",
  "threshold": 50,
  "lookback": 120,
  "min_history": 30,
  "min_duration_minutes": 10,
  "cooldown_minutes": 60,
  "hysteresis": 0.8
}
```

Supported conditions are `absolute_basis_threshold`, `rolling_z_score`, `rapid_expansion`, `rapid_contraction`, `reversal`, `sustained_divergence`, and `unusual_volume_divergence`. A blank `pair_id` evaluates every observed pair. Z-score and volume baselines use strictly earlier observations. Sustained divergence waits for its configured duration; an active condition clears below its hysteresis threshold, and cooldowns suppress repeat occurrences.

`POST /api/v1/alerts/{id}/replay` evaluates an enabled rule against the loaded historical observations and stores the run and deduplicated occurrences in one transaction. The response includes the run ID and generated occurrences. Retrieve a run later with `GET /api/v1/alert-replays/{id}`. Replaying does not enable a live notification service.

## Watchlists and preferences

`GET` and `POST /api/v1/watchlists` list and create watchlists. `GET`, `PATCH`, and `DELETE /api/v1/watchlists/{id}` read, rename, or remove one. Add and remove pair IDs with `POST` and `DELETE /api/v1/watchlists/{id}/items`; retrieve items with `GET` on the same path.

`GET /api/v1/settings` returns stored preferences. `PATCH /api/v1/settings` accepts a JSON object and upserts each key as a JSON value.
