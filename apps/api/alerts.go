package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	_ "modernc.org/sqlite"
)

type AlertRule struct {
	ID                 string  `json:"id"`
	Name               string  `json:"name"`
	PairID             string  `json:"pair_id"`
	Condition          string  `json:"condition"`
	Threshold          float64 `json:"threshold"`
	Lookback           int     `json:"lookback"`
	MinHistory         int     `json:"min_history"`
	MinDurationMinutes int     `json:"min_duration_minutes"`
	CooldownMinutes    int     `json:"cooldown_minutes"`
	Hysteresis         float64 `json:"hysteresis"`
	Enabled            bool    `json:"enabled"`
	CreatedAt          string  `json:"created_at"`
	UpdatedAt          string  `json:"updated_at"`
}

type AlertOccurrence struct {
	ID        int64   `json:"id"`
	RuleID    string  `json:"rule_id"`
	PairID    string  `json:"pair_id"`
	Asset     string  `json:"asset"`
	Condition string  `json:"condition"`
	Minute    string  `json:"minute"`
	Score     float64 `json:"score"`
	BasisBps  float64 `json:"basis_bps"`
	RunID     string  `json:"run_id"`
}

type alertStore struct{ db *sql.DB }

func openAlertStore(path string) (*alertStore, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	statements := []string{
		`PRAGMA journal_mode=WAL`, `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`,
		`CREATE TABLE IF NOT EXISTS alert_rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, pair_id TEXT NOT NULL DEFAULT '', condition TEXT NOT NULL, threshold REAL NOT NULL, lookback INTEGER NOT NULL, min_history INTEGER NOT NULL, min_duration_minutes INTEGER NOT NULL, cooldown_minutes INTEGER NOT NULL, hysteresis REAL NOT NULL, enabled INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS alert_replay_runs (id TEXT PRIMARY KEY, rule_id TEXT NOT NULL, started_at TEXT NOT NULL, completed_at TEXT NOT NULL, revision TEXT NOT NULL, occurrence_count INTEGER NOT NULL, status TEXT NOT NULL, FOREIGN KEY(rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS alert_occurrences (id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL, pair_id TEXT NOT NULL, asset TEXT NOT NULL, condition TEXT NOT NULL, minute_utc TEXT NOT NULL, score REAL NOT NULL, basis_bps REAL NOT NULL, run_id TEXT NOT NULL, UNIQUE(run_id,rule_id,pair_id,minute_utc), FOREIGN KEY(rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE, FOREIGN KEY(run_id) REFERENCES alert_replay_runs(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS watchlists (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS watchlist_items (watchlist_id TEXT NOT NULL, pair_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(watchlist_id,pair_id), FOREIGN KEY(watchlist_id) REFERENCES watchlists(id) ON DELETE CASCADE)`,
		`CREATE TABLE IF NOT EXISTS user_preferences (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
	}
	for _, statement := range statements {
		if _, err = db.Exec(statement); err != nil {
			db.Close()
			return nil, err
		}
	}
	return &alertStore{db: db}, nil
}

func (s *alertStore) routes(r chi.Router) {
	r.Get("/api/v1/alerts", s.listRules)
	r.Get("/api/v1/alerts/{id}", s.getRule)
	r.Post("/api/v1/alerts", s.createRule)
	r.Patch("/api/v1/alerts/{id}", s.updateRule)
	r.Delete("/api/v1/alerts/{id}", s.deleteRule)
	r.Post("/api/v1/alerts/{id}/replay", s.replayRule)
	r.Get("/api/v1/alert-replays/{id}", s.getReplay)
	r.Get("/api/v1/alert-occurrences", s.listOccurrences)
	r.Get("/api/v1/exports/alert-occurrences", s.exportOccurrences)
	r.Get("/api/v1/watchlists", s.listWatchlists)
	r.Get("/api/v1/watchlists/{id}", s.getWatchlist)
	r.Post("/api/v1/watchlists", s.createWatchlist)
	r.Patch("/api/v1/watchlists/{id}", s.updateWatchlist)
	r.Delete("/api/v1/watchlists/{id}", s.deleteWatchlist)
	r.Get("/api/v1/watchlists/{id}/items", s.listWatchlistItems)
	r.Post("/api/v1/watchlists/{id}/items", s.addWatchlistItem)
	r.Delete("/api/v1/watchlists/{id}/items/{pairID}", s.deleteWatchlistItem)
	r.Get("/api/v1/settings", s.getSettings)
	r.Patch("/api/v1/settings", s.patchSettings)
}

func alertJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func decodeAlert(r *http.Request, target any) error {
	d := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	d.DisallowUnknownFields()
	if err := d.Decode(target); err != nil {
		return err
	}
	var trailing any
	if err := d.Decode(&trailing); err != io.EOF {
		return errors.New("request must contain one JSON value")
	}
	return nil
}
func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}
func validRule(x AlertRule) error {
	if strings.TrimSpace(x.Name) == "" || len(x.Name) > 120 {
		return errors.New("name must contain 1 to 120 characters")
	}
	valid := map[string]bool{"absolute_basis_threshold": true, "rolling_z_score": true, "rapid_expansion": true, "rapid_contraction": true, "reversal": true, "sustained_divergence": true, "unusual_volume_divergence": true}
	if !valid[x.Condition] {
		return errors.New("unsupported alert condition")
	}
	if !finite(x.Threshold) || x.Threshold <= 0 || x.Threshold > 10000 {
		return errors.New("threshold must be finite and between 0 and 10000")
	}
	if x.Lookback == 0 {
		x.Lookback = 120
	}
	if x.MinHistory == 0 {
		x.MinHistory = 30
	}
	if x.MinDurationMinutes == 0 {
		x.MinDurationMinutes = 1
	}
	if x.Hysteresis == 0 {
		x.Hysteresis = .8
	}
	if x.Lookback < 10 || x.Lookback > 10000 || x.MinHistory < 10 || x.MinHistory > x.Lookback || x.MinDurationMinutes < 1 || x.MinDurationMinutes > 10080 || x.CooldownMinutes < 0 || x.CooldownMinutes > 525600 || !finite(x.Hysteresis) || x.Hysteresis <= 0 || x.Hysteresis >= 1 {
		return errors.New("invalid lookback, history, duration, cooldown, or hysteresis")
	}
	return nil
}
func scanRule(row interface{ Scan(...any) error }) (AlertRule, error) {
	var x AlertRule
	var enabled int
	err := row.Scan(&x.ID, &x.Name, &x.PairID, &x.Condition, &x.Threshold, &x.Lookback, &x.MinHistory, &x.MinDurationMinutes, &x.CooldownMinutes, &x.Hysteresis, &enabled, &x.CreatedAt, &x.UpdatedAt)
	x.Enabled = enabled != 0
	return x, err
}

const ruleColumns = `id,name,pair_id,condition,threshold,lookback,min_history,min_duration_minutes,cooldown_minutes,hysteresis,enabled,created_at,updated_at`

func (s *alertStore) listRules(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`SELECT ` + ruleColumns + ` FROM alert_rules ORDER BY created_at,id`)
	if err != nil {
		http.Error(w, "alert storage unavailable", 500)
		return
	}
	defer rows.Close()
	out := []AlertRule{}
	for rows.Next() {
		x, e := scanRule(rows)
		if e != nil {
			http.Error(w, "alert storage unavailable", 500)
			return
		}
		out = append(out, x)
	}
	alertJSON(w, 200, map[string]any{"items": out, "total": len(out)})
}
func (s *alertStore) createRule(w http.ResponseWriter, r *http.Request) {
	var x AlertRule
	if decodeAlert(r, &x) != nil {
		http.Error(w, "invalid alert rule", 400)
		return
	}
	if x.Lookback == 0 {
		x.Lookback = 120
	}
	if x.MinHistory == 0 {
		x.MinHistory = 30
	}
	if x.MinDurationMinutes == 0 {
		x.MinDurationMinutes = 1
	}
	if x.Hysteresis == 0 {
		x.Hysteresis = .8
	}
	if validRule(x) != nil {
		http.Error(w, "invalid alert rule", 400)
		return
	}
	if x.PairID != "" && !knownAlertPair(x.PairID) {
		http.Error(w, "pair_id has no observed historical data", 400)
		return
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	x.ID = newID()
	x.CreatedAt = now
	x.UpdatedAt = now
	_, err := s.db.Exec(`INSERT INTO alert_rules (`+ruleColumns+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, x.ID, x.Name, x.PairID, x.Condition, x.Threshold, x.Lookback, x.MinHistory, x.MinDurationMinutes, x.CooldownMinutes, x.Hysteresis, 1, now, now)
	if err != nil {
		http.Error(w, "alert rule could not be saved", 400)
		return
	}
	x.Enabled = true
	alertJSON(w, 201, x)
}
func (s *alertStore) findRule(id string) (AlertRule, error) {
	return scanRule(s.db.QueryRow(`SELECT `+ruleColumns+` FROM alert_rules WHERE id=?`, id))
}
func (s *alertStore) getRule(w http.ResponseWriter, r *http.Request) {
	x, err := s.findRule(chi.URLParam(r, "id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	alertJSON(w, 200, x)
}
func (s *alertStore) updateRule(w http.ResponseWriter, r *http.Request) {
	old, err := s.findRule(chi.URLParam(r, "id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	var patch map[string]json.RawMessage
	if decodeAlert(r, &patch) != nil {
		http.Error(w, "invalid rule update", 400)
		return
	}
	if len(patch) == 0 {
		http.Error(w, "provide at least one rule field", 400)
		return
	}
	allowed := map[string]bool{"name": true, "pair_id": true, "condition": true, "threshold": true, "lookback": true, "min_history": true, "min_duration_minutes": true, "cooldown_minutes": true, "hysteresis": true, "enabled": true}
	for key, raw := range patch {
		if !allowed[key] {
			http.Error(w, "unknown alert rule field", 400)
			return
		}
		var target any
		switch key {
		case "name", "pair_id", "condition":
			target = new(string)
		case "threshold", "hysteresis":
			target = new(float64)
		case "lookback", "min_history", "min_duration_minutes", "cooldown_minutes":
			target = new(int)
		case "enabled":
			target = new(bool)
		}
		if json.Unmarshal(raw, target) != nil {
			http.Error(w, "invalid alert rule field", 400)
			return
		}
	}
	b, _ := json.Marshal(old)
	_ = json.Unmarshal(b, &old)
	if v, ok := patch["name"]; ok {
		_ = json.Unmarshal(v, &old.Name)
	}
	if v, ok := patch["pair_id"]; ok {
		_ = json.Unmarshal(v, &old.PairID)
	}
	if v, ok := patch["condition"]; ok {
		_ = json.Unmarshal(v, &old.Condition)
	}
	if v, ok := patch["threshold"]; ok {
		_ = json.Unmarshal(v, &old.Threshold)
	}
	if v, ok := patch["lookback"]; ok {
		_ = json.Unmarshal(v, &old.Lookback)
	}
	if v, ok := patch["min_history"]; ok {
		_ = json.Unmarshal(v, &old.MinHistory)
	}
	if v, ok := patch["min_duration_minutes"]; ok {
		_ = json.Unmarshal(v, &old.MinDurationMinutes)
	}
	if v, ok := patch["cooldown_minutes"]; ok {
		_ = json.Unmarshal(v, &old.CooldownMinutes)
	}
	if v, ok := patch["hysteresis"]; ok {
		_ = json.Unmarshal(v, &old.Hysteresis)
	}
	if v, ok := patch["enabled"]; ok {
		_ = json.Unmarshal(v, &old.Enabled)
	}
	if validRule(old) != nil {
		http.Error(w, "invalid alert rule", 400)
		return
	}
	if old.PairID != "" && !knownAlertPair(old.PairID) {
		http.Error(w, "pair_id has no observed historical data", 400)
		return
	}
	old.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.db.Exec(`UPDATE alert_rules SET name=?,pair_id=?,condition=?,threshold=?,lookback=?,min_history=?,min_duration_minutes=?,cooldown_minutes=?,hysteresis=?,enabled=?,updated_at=? WHERE id=?`, old.Name, old.PairID, old.Condition, old.Threshold, old.Lookback, old.MinHistory, old.MinDurationMinutes, old.CooldownMinutes, old.Hysteresis, boolInt(old.Enabled), old.UpdatedAt, old.ID)
	if err != nil {
		http.Error(w, "alert rule could not be updated", 500)
		return
	}
	alertJSON(w, 200, old)
}
func knownAlertPair(id string) bool {
	for _, row := range load().Observations {
		if row.PairID == id {
			return true
		}
	}
	return false
}
func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}
func (s *alertStore) deleteRule(w http.ResponseWriter, r *http.Request) {
	res, err := s.db.Exec(`DELETE FROM alert_rules WHERE id=?`, chi.URLParam(r, "id"))
	if err != nil {
		http.Error(w, "alert rule could not be deleted", 500)
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		http.NotFound(w, r)
		return
	}
	w.WriteHeader(204)
}

func ruleMatches(x AlertRule, row Observation, history []Observation) (float64, bool) {
	cfg := eventDetectorConfig{method: x.Condition, threshold: x.Threshold, lookback: x.Lookback, minHistory: x.MinHistory}
	if x.Condition == "reversal" || x.Condition == "sustained_divergence" {
		cfg.method = "absolute_basis_threshold"
	}
	score, qualifies, evaluable := evaluateDetector(row, history, cfg)
	if !evaluable {
		return score, false
	}
	if x.Condition == "reversal" && len(history) > 0 {
		qualifies = history[len(history)-1].BasisBps*row.BasisBps < 0 && math.Abs(row.BasisBps) >= x.Threshold
		score = math.Abs(row.BasisBps - history[len(history)-1].BasisBps)
	}
	return score, qualifies
}
func (s *alertStore) replayRule(w http.ResponseWriter, r *http.Request) {
	rule, err := s.findRule(chi.URLParam(r, "id"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if !rule.Enabled {
		http.Error(w, "alert rule is disabled", 409)
		return
	}
	dataset := load()
	if len(dataset.Observations) == 0 {
		http.Error(w, "analytical observations unavailable", 503)
		return
	}
	started := time.Now().UTC()
	runID := newID()
	tx, err := s.db.BeginTx(r.Context(), nil)
	if err != nil {
		http.Error(w, "alert storage unavailable", 500)
		return
	}
	_, err = tx.Exec(`INSERT INTO alert_replay_runs(id,rule_id,started_at,completed_at,revision,occurrence_count,status) VALUES(?,?,?,?,?,?,?)`, runID, rule.ID, started.Format(time.RFC3339Nano), started.Format(time.RFC3339Nano), dataset.Revision, 0, "running")
	if err != nil {
		tx.Rollback()
		http.Error(w, "replay could not start", 500)
		return
	}
	rows := append([]Observation(nil), dataset.Observations...)
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].PairID == rows[j].PairID {
			if rows[i].Minute != rows[j].Minute {
				return rows[i].Minute < rows[j].Minute
			}
			if rows[i].BasisBps != rows[j].BasisBps {
				return rows[i].BasisBps < rows[j].BasisBps
			}
			if rows[i].Spot != rows[j].Spot {
				return rows[i].Spot < rows[j].Spot
			}
			return rows[i].Perp < rows[j].Perp
		}
		return rows[i].PairID < rows[j].PairID
	})
	var history []Observation
	lastPair := ""
	active := false
	var pendingStart time.Time
	lastFired := map[string]time.Time{}
	seen := map[string]bool{}
	occurrences := []AlertOccurrence{}
	for _, row := range rows {
		if rule.PairID != "" && row.PairID != rule.PairID {
			continue
		}
		if row.PairID != lastPair {
			history = nil
			active = false
			pendingStart = time.Time{}
			lastPair = row.PairID
		}
		occurrenceKey := row.PairID + "\x00" + row.Minute
		if seen[occurrenceKey] {
			continue
		}
		seen[occurrenceKey] = true
		evaluationRule := rule
		if active {
			evaluationRule.Threshold *= rule.Hysteresis
		}
		score, qualifies := ruleMatches(evaluationRule, row, history)
		observedAt, _ := time.Parse(time.RFC3339, row.Minute)
		if rule.Condition == "sustained_divergence" {
			if qualifies {
				if pendingStart.IsZero() {
					pendingStart = observedAt
				}
				qualifies = observedAt.Sub(pendingStart)+time.Minute >= time.Duration(rule.MinDurationMinutes)*time.Minute
			} else {
				pendingStart = time.Time{}
			}
		}
		if qualifies && !active {
			active = true
			if prev, ok := lastFired[row.PairID]; !ok || observedAt.Sub(prev) >= time.Duration(rule.CooldownMinutes)*time.Minute {
				result, e := tx.Exec(`INSERT INTO alert_occurrences(rule_id,pair_id,asset,condition,minute_utc,score,basis_bps,run_id) VALUES(?,?,?,?,?,?,?,?)`, rule.ID, row.PairID, row.Asset, rule.Condition, row.Minute, score, row.BasisBps, runID)
				if e != nil {
					tx.Rollback()
					http.Error(w, "occurrence persistence failed", 500)
					return
				}
				lastFired[row.PairID] = observedAt
				occurrenceID, _ := result.LastInsertId()
				occurrences = append(occurrences, AlertOccurrence{ID: occurrenceID, RuleID: rule.ID, PairID: row.PairID, Asset: row.Asset, Condition: rule.Condition, Minute: row.Minute, Score: score, BasisBps: row.BasisBps, RunID: runID})
			}
		}
		if !qualifies && active {
			active = false
			pendingStart = time.Time{}
		}
		history = append(history, row)
	}
	finished := time.Now().UTC()
	_, err = tx.Exec(`UPDATE alert_replay_runs SET completed_at=?,occurrence_count=?,status='completed' WHERE id=?`, finished.Format(time.RFC3339Nano), len(occurrences), runID)
	if err == nil {
		err = tx.Commit()
	} else {
		tx.Rollback()
	}
	if err != nil {
		http.Error(w, "replay could not be finalized", 500)
		return
	}
	alertJSON(w, 201, map[string]any{"id": runID, "rule_id": rule.ID, "started_at": started, "completed_at": finished, "revision": dataset.Revision, "occurrence_count": len(occurrences), "status": "completed", "items": occurrences})
}
func (s *alertStore) getReplay(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var run struct {
		ID, RuleID, StartedAt, CompletedAt, Revision, Status string
		Count                                                int
	}
	err := s.db.QueryRow(`SELECT id,rule_id,started_at,completed_at,revision,occurrence_count,status FROM alert_replay_runs WHERE id=?`, id).Scan(&run.ID, &run.RuleID, &run.StartedAt, &run.CompletedAt, &run.Revision, &run.Count, &run.Status)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	rows, err := s.db.Query(`SELECT id,rule_id,pair_id,asset,condition,minute_utc,score,basis_bps,run_id FROM alert_occurrences WHERE run_id=? ORDER BY minute_utc,pair_id`, id)
	if err != nil {
		http.Error(w, "replay results unavailable", 500)
		return
	}
	defer rows.Close()
	items := []AlertOccurrence{}
	for rows.Next() {
		var x AlertOccurrence
		if rows.Scan(&x.ID, &x.RuleID, &x.PairID, &x.Asset, &x.Condition, &x.Minute, &x.Score, &x.BasisBps, &x.RunID) == nil {
			items = append(items, x)
		}
	}
	alertJSON(w, 200, map[string]any{"id": run.ID, "rule_id": run.RuleID, "started_at": run.StartedAt, "completed_at": run.CompletedAt, "revision": run.Revision, "occurrence_count": run.Count, "status": run.Status, "items": items})
}

func (s *alertStore) listOccurrences(w http.ResponseWriter, r *http.Request) {
	limit, err := boundedQueryInt(r, "limit", 100, 1, 500)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	offset, err := boundedQueryInt(r, "offset", 0, 0, 1_000_000)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	where := []string{}
	args := []any{}
	for _, filter := range []struct{ key, column string }{{"rule_id", "rule_id"}, {"pair_id", "pair_id"}, {"run_id", "run_id"}} {
		if value := r.URL.Query().Get(filter.key); value != "" {
			where = append(where, filter.column+"=?")
			args = append(args, value)
		}
	}
	clause := ""
	if len(where) > 0 {
		clause = " WHERE " + strings.Join(where, " AND ")
	}
	var total int
	if err = s.db.QueryRow(`SELECT COUNT(*) FROM alert_occurrences`+clause, args...).Scan(&total); err != nil {
		http.Error(w, "occurrences unavailable", 500)
		return
	}
	args = append(args, limit, offset)
	rows, err := s.db.Query(`SELECT id,rule_id,pair_id,asset,condition,minute_utc,score,basis_bps,run_id FROM alert_occurrences`+clause+` ORDER BY minute_utc DESC,id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		http.Error(w, "occurrences unavailable", 500)
		return
	}
	defer rows.Close()
	items := []AlertOccurrence{}
	for rows.Next() {
		var item AlertOccurrence
		if err = rows.Scan(&item.ID, &item.RuleID, &item.PairID, &item.Asset, &item.Condition, &item.Minute, &item.Score, &item.BasisBps, &item.RunID); err != nil {
			http.Error(w, "occurrences unavailable", 500)
			return
		}
		items = append(items, item)
	}
	if rows.Err() != nil {
		http.Error(w, "occurrences unavailable", 500)
		return
	}
	alertJSON(w, 200, map[string]any{"items": items, "total": total, "limit": limit, "offset": offset})
}
func (s *alertStore) exportOccurrences(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`SELECT id,rule_id,pair_id,asset,condition,minute_utc,score,basis_bps,run_id FROM alert_occurrences ORDER BY minute_utc DESC,id DESC`)
	if err != nil {
		http.Error(w, "occurrences unavailable", 500)
		return
	}
	defer rows.Close()
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=alert-occurrences.csv")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	writer := csv.NewWriter(w)
	_ = writer.Write([]string{"id", "rule_id", "pair_id", "asset", "condition", "minute_utc", "score", "basis_bps", "run_id"})
	for rows.Next() {
		var id int64
		var rule, pair, asset, condition, minute, run string
		var score, basis float64
		if err = rows.Scan(&id, &rule, &pair, &asset, &condition, &minute, &score, &basis, &run); err != nil {
			return
		}
		_ = writer.Write([]string{fmt.Sprint(id), csvValue(rule), csvValue(pair), csvValue(asset), csvValue(condition), minute, fmt.Sprint(score), fmt.Sprint(basis), csvValue(run)})
	}
	writer.Flush()
}

func (s *alertStore) listWatchlists(w http.ResponseWriter, r *http.Request) {
	rows, e := s.db.Query(`SELECT id,name,created_at,updated_at FROM watchlists ORDER BY name`)
	if e != nil {
		http.Error(w, "storage unavailable", 500)
		return
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, n, c, u string
		if rows.Scan(&id, &n, &c, &u) == nil {
			out = append(out, map[string]any{"id": id, "name": n, "created_at": c, "updated_at": u})
		}
	}
	alertJSON(w, 200, map[string]any{"items": out, "total": len(out)})
}
func (s *alertStore) getWatchlist(w http.ResponseWriter, r *http.Request) {
	var id, name, created, updated string
	err := s.db.QueryRow(`SELECT id,name,created_at,updated_at FROM watchlists WHERE id=?`, chi.URLParam(r, "id")).Scan(&id, &name, &created, &updated)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	alertJSON(w, 200, map[string]any{"id": id, "name": name, "created_at": created, "updated_at": updated})
}
func (s *alertStore) createWatchlist(w http.ResponseWriter, r *http.Request) {
	var x struct {
		Name string `json:"name"`
	}
	if decodeAlert(r, &x) != nil || strings.TrimSpace(x.Name) == "" || len(x.Name) > 120 {
		http.Error(w, "invalid watchlist name", 400)
		return
	}
	x.Name = strings.TrimSpace(x.Name)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	id := newID()
	_, e := s.db.Exec(`INSERT INTO watchlists(id,name,created_at,updated_at) VALUES(?,?,?,?)`, id, x.Name, now, now)
	if e != nil {
		http.Error(w, "watchlist could not be saved", 409)
		return
	}
	alertJSON(w, 201, map[string]any{"id": id, "name": x.Name, "created_at": now, "updated_at": now})
}
func (s *alertStore) updateWatchlist(w http.ResponseWriter, r *http.Request) {
	var x struct {
		Name string `json:"name"`
	}
	if decodeAlert(r, &x) != nil || strings.TrimSpace(x.Name) == "" || len(x.Name) > 120 {
		http.Error(w, "invalid watchlist name", 400)
		return
	}
	x.Name = strings.TrimSpace(x.Name)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	res, err := s.db.Exec(`UPDATE watchlists SET name=?,updated_at=? WHERE id=?`, x.Name, now, chi.URLParam(r, "id"))
	if err != nil {
		http.Error(w, "watchlist name already exists or could not be saved", 409)
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		http.NotFound(w, r)
		return
	}
	alertJSON(w, 200, map[string]any{"id": chi.URLParam(r, "id"), "name": x.Name, "updated_at": now})
}
func (s *alertStore) deleteWatchlist(w http.ResponseWriter, r *http.Request) {
	res, e := s.db.Exec(`DELETE FROM watchlists WHERE id=?`, chi.URLParam(r, "id"))
	if e != nil {
		http.Error(w, "watchlist could not be deleted", 500)
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		http.NotFound(w, r)
		return
	}
	w.WriteHeader(204)
}
func (s *alertStore) listWatchlistItems(w http.ResponseWriter, r *http.Request) {
	var exists int
	if s.db.QueryRow(`SELECT 1 FROM watchlists WHERE id=?`, chi.URLParam(r, "id")).Scan(&exists) != nil {
		http.NotFound(w, r)
		return
	}
	rows, e := s.db.Query(`SELECT pair_id,created_at FROM watchlist_items WHERE watchlist_id=? ORDER BY pair_id`, chi.URLParam(r, "id"))
	if e != nil {
		http.Error(w, "watchlist unavailable", 404)
		return
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var id, created string
		if rows.Scan(&id, &created) == nil {
			out = append(out, map[string]string{"pair_id": id, "created_at": created})
		}
	}
	alertJSON(w, 200, map[string]any{"items": out, "total": len(out)})
}
func (s *alertStore) addWatchlistItem(w http.ResponseWriter, r *http.Request) {
	var x struct {
		PairID string `json:"pair_id"`
	}
	if decodeAlert(r, &x) != nil || strings.TrimSpace(x.PairID) == "" {
		http.Error(w, "pair_id is required", 400)
		return
	}
	if !knownAlertPair(x.PairID) {
		http.Error(w, "pair_id has no observed historical data", 400)
		return
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, e := s.db.Exec(`INSERT INTO watchlist_items(watchlist_id,pair_id,created_at) VALUES(?,?,?) ON CONFLICT(watchlist_id,pair_id) DO NOTHING`, chi.URLParam(r, "id"), x.PairID, now)
	if e != nil {
		http.Error(w, "watchlist item could not be saved", 404)
		return
	}
	alertJSON(w, 201, map[string]string{"pair_id": x.PairID, "created_at": now})
}
func (s *alertStore) deleteWatchlistItem(w http.ResponseWriter, r *http.Request) {
	res, e := s.db.Exec(`DELETE FROM watchlist_items WHERE watchlist_id=? AND pair_id=?`, chi.URLParam(r, "id"), chi.URLParam(r, "pairID"))
	if e != nil {
		http.Error(w, "watchlist item could not be deleted", 500)
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		http.NotFound(w, r)
		return
	}
	w.WriteHeader(204)
}
func (s *alertStore) getSettings(w http.ResponseWriter, r *http.Request) {
	rows, e := s.db.Query(`SELECT key,value_json,updated_at FROM user_preferences ORDER BY key`)
	if e != nil {
		http.Error(w, "settings unavailable", 500)
		return
	}
	defer rows.Close()
	values := map[string]json.RawMessage{}
	updated := map[string]string{}
	for rows.Next() {
		var k, v, t string
		if rows.Scan(&k, &v, &t) == nil {
			values[k] = json.RawMessage(v)
			updated[k] = t
		}
	}
	alertJSON(w, 200, map[string]any{"preferences": values, "updated_at": updated})
}
func (s *alertStore) patchSettings(w http.ResponseWriter, r *http.Request) {
	var values map[string]json.RawMessage
	if decodeAlert(r, &values) != nil || len(values) == 0 || len(values) > 100 {
		http.Error(w, "provide 1 to 100 preference values", 400)
		return
	}
	tx, e := s.db.BeginTx(r.Context(), nil)
	if e != nil {
		http.Error(w, "settings unavailable", 500)
		return
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for k, v := range values {
		if strings.TrimSpace(k) == "" || len(k) > 100 || !json.Valid(v) {
			tx.Rollback()
			http.Error(w, "invalid preference", 400)
			return
		}
		if _, e = tx.Exec(`INSERT INTO user_preferences(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`, k, string(v), now); e != nil {
			tx.Rollback()
			http.Error(w, "settings could not be saved", 500)
			return
		}
	}
	if tx.Commit() != nil {
		http.Error(w, "settings could not be saved", 500)
		return
	}
	s.getSettings(w, r)
}
