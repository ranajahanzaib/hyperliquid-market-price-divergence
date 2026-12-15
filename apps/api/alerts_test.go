package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func newAlertTestServer(t *testing.T) (*alertStore, http.Handler) {
	t.Helper()
	store, err := openAlertStore(filepath.Join(t.TempDir(), "alerts.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.db.Close() })
	router := chi.NewRouter()
	store.routes(router)
	return store, router
}

func alertRequest(handler http.Handler, method, path string, body any) *httptest.ResponseRecorder {
	var requestBody bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&requestBody).Encode(body)
	}
	request := httptest.NewRequest(method, path, &requestBody)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func seedOccurrence(t *testing.T, store *alertStore, id, runID, ruleID, pairID, asset, minute string, basis float64) {
	t.Helper()
	now := time.Date(2025, 11, 18, 0, 0, 0, 0, time.UTC).Format(time.RFC3339)
	_, err := store.db.Exec(`INSERT INTO alert_rules
		(id,name,pair_id,condition,threshold,lookback,min_history,min_duration_minutes,cooldown_minutes,hysteresis,enabled,created_at,updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, ruleID, "test rule", "", "absolute_basis_threshold", 50, 120, 30, 1, 0, .8, 1, now, now)
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.db.Exec(`INSERT INTO alert_replay_runs
		(id,rule_id,started_at,completed_at,revision,occurrence_count,status) VALUES(?,?,?,?,?,?,?)`, runID, ruleID, now, now, "fixture", 1, "completed")
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.db.Exec(`INSERT INTO alert_occurrences
		(id,rule_id,pair_id,asset,condition,minute_utc,score,basis_bps,run_id) VALUES(?,?,?,?,?,?,?,?,?)`, id, ruleID, pairID, asset, "absolute_basis_threshold", minute, 50.0, basis, runID)
	if err != nil {
		t.Fatal(err)
	}
}

func TestValidRuleRejectsInvalidBoundaries(t *testing.T) {
	base := AlertRule{Name: "threshold", Condition: "absolute_basis_threshold", Threshold: 50, Lookback: 120, MinHistory: 30, MinDurationMinutes: 1, Hysteresis: .8}
	tests := []struct {
		name   string
		change func(*AlertRule)
	}{
		{"blank name", func(rule *AlertRule) { rule.Name = "  " }},
		{"unsupported condition", func(rule *AlertRule) { rule.Condition = "sql" }},
		{"zero threshold", func(rule *AlertRule) { rule.Threshold = 0 }},
		{"infinite threshold", func(rule *AlertRule) { rule.Threshold = math.Inf(1) }},
		{"history exceeds lookback", func(rule *AlertRule) { rule.MinHistory = 121 }},
		{"duration exceeds maximum", func(rule *AlertRule) { rule.MinDurationMinutes = 10081 }},
		{"negative cooldown", func(rule *AlertRule) { rule.CooldownMinutes = -1 }},
		{"hysteresis outside range", func(rule *AlertRule) { rule.Hysteresis = 1 }},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			rule := base
			test.change(&rule)
			if err := validRule(rule); err == nil {
				t.Fatal("validRule accepted an invalid rule")
			}
		})
	}
}

func TestAlertRuleLifecycleAndReplayCooldown(t *testing.T) {
	_, handler := newAlertTestServer(t)
	rows := []Observation{
		{Minute: "2025-11-18T00:00:00Z", PairID: "fixture-pair", Asset: "FIX", Spot: 100, Perp: 101, BasisBps: 100},
		{Minute: "2025-11-18T00:01:00Z", PairID: "fixture-pair", Asset: "FIX", Spot: 100, Perp: 101, BasisBps: 100},
		{Minute: "2025-11-18T00:02:00Z", PairID: "fixture-pair", Asset: "FIX", Spot: 100, Perp: 100, BasisBps: 0},
		{Minute: "2025-11-18T00:03:00Z", PairID: "fixture-pair", Asset: "FIX", Spot: 100, Perp: 99, BasisBps: -100},
		{Minute: "2025-11-18T00:04:00Z", PairID: "fixture-pair", Asset: "FIX", Spot: 100, Perp: 99, BasisBps: -100},
	}
	data, err := json.Marshal(Dataset{Revision: "test-revision", Observations: rows})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "basis.json")
	if err = os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BASIS_DATA_FILE", path)

	created := alertRequest(handler, http.MethodPost, "/api/v1/alerts", map[string]any{
		"name": "fixture cooldown", "pair_id": "fixture-pair", "condition": "absolute_basis_threshold",
		"threshold": 50, "cooldown_minutes": 60,
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create rule: status=%d body=%s", created.Code, created.Body)
	}
	var rule AlertRule
	if err = json.Unmarshal(created.Body.Bytes(), &rule); err != nil {
		t.Fatal(err)
	}
	if got := alertRequest(handler, http.MethodGet, "/api/v1/alerts/"+rule.ID, nil); got.Code != http.StatusOK {
		t.Fatalf("get rule: status=%d", got.Code)
	}
	updated := alertRequest(handler, http.MethodPatch, "/api/v1/alerts/"+rule.ID, map[string]any{"enabled": false})
	if updated.Code != http.StatusOK {
		t.Fatalf("disable rule: status=%d body=%s", updated.Code, updated.Body)
	}
	if got := alertRequest(handler, http.MethodPost, "/api/v1/alerts/"+rule.ID+"/replay", nil); got.Code != http.StatusConflict {
		t.Fatalf("disabled replay status=%d, want 409", got.Code)
	}
	alertRequest(handler, http.MethodPatch, "/api/v1/alerts/"+rule.ID, map[string]any{"enabled": true})
	replay := alertRequest(handler, http.MethodPost, "/api/v1/alerts/"+rule.ID+"/replay", nil)
	if replay.Code != http.StatusCreated {
		t.Fatalf("replay status=%d body=%s", replay.Code, replay.Body)
	}
	var replayResult struct {
		ID              string `json:"id"`
		OccurrenceCount int    `json:"occurrence_count"`
	}
	if err = json.Unmarshal(replay.Body.Bytes(), &replayResult); err != nil {
		t.Fatal(err)
	}
	if replayResult.OccurrenceCount != 1 {
		t.Fatalf("cooldown produced %d occurrences, want 1", replayResult.OccurrenceCount)
	}
	if got := alertRequest(handler, http.MethodGet, "/api/v1/alert-replays/"+replayResult.ID, nil); got.Code != http.StatusOK {
		t.Fatalf("get replay: status=%d", got.Code)
	}
	if got := alertRequest(handler, http.MethodDelete, "/api/v1/alerts/"+rule.ID, nil); got.Code != http.StatusNoContent {
		t.Fatalf("delete rule: status=%d", got.Code)
	}
}

func TestOccurrencePaginationFilteringAndInjectionResistance(t *testing.T) {
	store, handler := newAlertTestServer(t)
	for index := 0; index < 3; index++ {
		seedOccurrence(t, store, fmt.Sprint(index+1), fmt.Sprintf("run-%d", index), "rule-a", "pair-a", "A", fmt.Sprintf("2025-11-18T00:0%d:00Z", index), float64(index))
	}
	seedOccurrence(t, store, "4", "run-other", "rule-b", "pair-b", "B", "2025-11-18T00:04:00Z", 4)

	page := alertRequest(handler, http.MethodGet, "/api/v1/alert-occurrences?limit=2&offset=1&rule_id=rule-a", nil)
	if page.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", page.Code, page.Body)
	}
	var result struct {
		Items  []AlertOccurrence `json:"items"`
		Total  int               `json:"total"`
		Offset int               `json:"offset"`
	}
	if err := json.Unmarshal(page.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Total != 3 || result.Offset != 1 || len(result.Items) != 2 || result.Items[0].ID != 2 {
		t.Fatalf("unexpected page: %+v", result)
	}
	injection := alertRequest(handler, http.MethodGet, "/api/v1/alert-occurrences?rule_id=%27%20OR%201%3D1%20--", nil)
	if injection.Code != http.StatusOK || !strings.Contains(injection.Body.String(), `"total":0`) {
		t.Fatalf("filter was not treated as a value: status=%d body=%s", injection.Code, injection.Body)
	}
	if bad := alertRequest(handler, http.MethodGet, "/api/v1/alert-occurrences?limit=501", nil); bad.Code != http.StatusBadRequest {
		t.Fatalf("invalid pagination status=%d, want 400", bad.Code)
	}
}

func TestOccurrenceExportEscapesFormulaCells(t *testing.T) {
	store, handler := newAlertTestServer(t)
	seedOccurrence(t, store, "1", "run-a", "rule-a", "pair-a", "=IMPORTXML", "2025-11-18T00:00:00Z", 75)
	response := alertRequest(handler, http.MethodGet, "/api/v1/exports/alert-occurrences", nil)
	if response.Code != http.StatusOK || !strings.Contains(response.Header().Get("Content-Type"), "text/csv") {
		t.Fatalf("export response status=%d headers=%v", response.Code, response.Header())
	}
	if !strings.Contains(response.Body.String(), "'=IMPORTXML") {
		t.Fatalf("formula-like cell was not escaped: %s", response.Body)
	}
}

func TestWatchlistConcurrentCreatesAndSQLLikeNames(t *testing.T) {
	_, handler := newAlertTestServer(t)
	const count = 12
	var wait sync.WaitGroup
	statuses := make(chan int, count)
	for index := 0; index < count; index++ {
		wait.Add(1)
		go func(index int) {
			defer wait.Done()
			response := alertRequest(handler, http.MethodPost, "/api/v1/watchlists", map[string]string{"name": fmt.Sprintf("list %d ' OR 1=1 --", index)})
			statuses <- response.Code
		}(index)
	}
	wait.Wait()
	close(statuses)
	for status := range statuses {
		if status != http.StatusCreated {
			t.Fatalf("concurrent create status=%d, want 201", status)
		}
	}
	listed := alertRequest(handler, http.MethodGet, "/api/v1/watchlists", nil)
	if listed.Code != http.StatusOK || !strings.Contains(listed.Body.String(), `"total":12`) {
		t.Fatalf("watchlist count response: status=%d body=%s", listed.Code, listed.Body)
	}
}

func TestReplayReportsMissingAnalyticalData(t *testing.T) {
	store, handler := newAlertTestServer(t)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := store.db.Exec(`INSERT INTO alert_rules
		(id,name,pair_id,condition,threshold,lookback,min_history,min_duration_minutes,cooldown_minutes,hysteresis,enabled,created_at,updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, "rule-empty", "empty", "", "absolute_basis_threshold", 50, 120, 30, 1, 0, .8, 1, now, now)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "missing.json")
	if err = os.WriteFile(path, []byte(`{"observations":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("BASIS_DATA_FILE", path)
	response := alertRequest(handler, http.MethodPost, "/api/v1/alerts/rule-empty/replay", nil)
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("empty replay status=%d, want 503", response.Code)
	}
}
