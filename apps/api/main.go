package main

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
)

type Observation struct {
	Minute     string  `json:"minute"`
	PairID     string  `json:"pair_id"`
	Asset      string  `json:"asset"`
	Venue      string  `json:"venue"`
	SpotCoin   string  `json:"spot_coin"`
	PerpCoin   string  `json:"perp_coin"`
	Spot       float64 `json:"spot"`
	Perp       float64 `json:"perp"`
	Basis      float64 `json:"basis"`
	BasisBps   float64 `json:"basis_bps"`
	SpotVolume float64 `json:"spot_volume"`
	PerpVolume float64 `json:"perp_volume"`
}
type Dataset struct {
	Revision     string           `json:"revision"`
	AsOf         string           `json:"as_of"`
	Observations []Observation    `json:"observations"`
	Pairs        []map[string]any `json:"pairs"`
}
type VolumeObservation struct {
	Minute                string   `json:"minute"`
	PairID                string   `json:"pair_id"`
	Asset                 string   `json:"asset"`
	SpotExecutionCount    uint64   `json:"spot_execution_count"`
	SpotBaseQuantity      float64  `json:"spot_base_quantity"`
	SpotQuoteNotionalUSDC float64  `json:"spot_quote_notional_usdc"`
	SpotVWAP              *float64 `json:"spot_vwap"`
	SpotLargestExecution  float64  `json:"spot_largest_execution"`
	SpotMeanExecutionSize *float64 `json:"spot_mean_execution_size"`
	SpotP50ExecutionSize  *float64 `json:"spot_p50_execution_size"`
	SpotP90ExecutionSize  *float64 `json:"spot_p90_execution_size"`
	SpotP99ExecutionSize  *float64 `json:"spot_p99_execution_size"`
	PerpExecutionCount    uint64   `json:"perp_execution_count"`
	PerpBaseQuantity      float64  `json:"perp_base_quantity"`
	PerpQuoteNotionalUSDC float64  `json:"perp_quote_notional_usdc"`
	PerpVWAP              *float64 `json:"perp_vwap"`
	PerpLargestExecution  float64  `json:"perp_largest_execution"`
	PerpMeanExecutionSize *float64 `json:"perp_mean_execution_size"`
	PerpP50ExecutionSize  *float64 `json:"perp_p50_execution_size"`
	PerpP90ExecutionSize  *float64 `json:"perp_p90_execution_size"`
	PerpP99ExecutionSize  *float64 `json:"perp_p99_execution_size"`
	VolumeRatio           *float64 `json:"volume_ratio_perp_to_spot"`
	VolumeShare           *float64 `json:"volume_share_perp"`
	VWAPBasisBps          *float64 `json:"vwap_basis_bps"`
}
type FillDataset struct {
	Revision     string              `json:"revision"`
	Method       string              `json:"method"`
	Observations []VolumeObservation `json:"observations"`
}
type IngestionManifestEntry struct {
	Dataset          string `json:"dataset"`
	SourceFile       string `json:"source_file"`
	PartitionDate    string `json:"partition_date"`
	Venue            string `json:"venue"`
	RetrievedAt      string `json:"retrieved_at"`
	SHA256           string `json:"sha256"`
	SourceSHA256     string `json:"source_sha256"`
	Bytes            int64  `json:"bytes"`
	RowCount         int64  `json:"row_count"`
	SourceRevision   string `json:"source_revision"`
	DownloadStatus   string `json:"download_status"`
	ProcessingStatus string `json:"processing_status"`
}

func load() Dataset {
	b, err := os.ReadFile(env("BASIS_DATA_FILE", "../../data/processed/basis.json"))
	if err != nil {
		return Dataset{}
	}
	var d Dataset
	if json.Unmarshal(b, &d) != nil {
		return Dataset{}
	}
	return d
}
func loadRegistry() []map[string]any {
	b, err := os.ReadFile(env("PAIR_REGISTRY_FILE", "../../config/pairs.json"))
	if err != nil {
		return []map[string]any{}
	}
	var registry struct {
		Pairs []map[string]any `json:"pairs"`
	}
	if json.Unmarshal(b, &registry) != nil {
		return []map[string]any{}
	}
	return registry.Pairs
}
func loadFills() (FillDataset, bool) {
	b, err := os.ReadFile(env("BASIS_FILL_DATA_FILE", "../../data/processed/fills.json"))
	if err != nil {
		return FillDataset{}, false
	}
	var d FillDataset
	if json.Unmarshal(b, &d) != nil {
		return FillDataset{}, false
	}
	return d, true
}
func loadManifest() []IngestionManifestEntry {
	b, err := os.ReadFile(env("INGESTION_MANIFEST_FILE", "../../data/metadata/ingestion_manifest.json"))
	if err != nil {
		return []IngestionManifestEntry{}
	}
	var entries []IngestionManifestEntry
	if json.Unmarshal(b, &entries) != nil {
		return []IngestionManifestEntry{}
	}
	return entries
}
func loadQualityFile(path string) map[string]any {
	b, err := os.ReadFile(path)
	if err != nil {
		return map[string]any{}
	}
	var value map[string]any
	if json.Unmarshal(b, &value) != nil {
		return map[string]any{}
	}
	return value
}
func partitionCoverage(d Dataset, manifest []IngestionManifestEntry) []map[string]any {
	if len(d.Observations) == 0 {
		return []map[string]any{}
	}
	first, last := "", ""
	for _, row := range d.Observations {
		if len(row.Minute) < len("2006-01-02") {
			continue
		}
		day := row.Minute[:10]
		if first == "" {
			first, last = day, day
			continue
		}
		if day < first {
			first = day
		}
		if day > last {
			last = day
		}
	}
	if first == "" {
		return []map[string]any{}
	}
	start, e1 := time.Parse("2006-01-02", first)
	end, e2 := time.Parse("2006-01-02", last)
	if e1 != nil || e2 != nil || end.Before(start) {
		return []map[string]any{}
	}
	expectedDates := map[string]bool{}
	for day := start; !day.After(end); day = day.AddDate(0, 0, 1) {
		expectedDates[day.Format("2006-01-02")] = true
	}
	out := []map[string]any{}
	for _, dataset := range []string{"candles_1m", "fills_spot", "fills_perp"} {
		available := map[string]bool{}
		staleDates := map[string]bool{}
		var bytes int64
		for _, entry := range manifest {
			if entry.Dataset != dataset || !expectedDates[entry.PartitionDate] {
				continue
			}
			available[entry.PartitionDate] = true
			bytes += entry.Bytes
			if entry.ProcessingStatus != "processed" || entry.SourceRevision != "" && entry.SourceRevision != d.Revision {
				staleDates[entry.PartitionDate] = true
			}
		}
		stale := len(staleDates)
		missing := len(expectedDates) - len(available)
		missingPct := 0.0
		if len(expectedDates) > 0 {
			missingPct = float64(missing) / float64(len(expectedDates)) * 100
		}
		stalePct := 0.0
		if len(available) > 0 {
			stalePct = float64(stale) / float64(len(available)) * 100
		}
		out = append(out, map[string]any{"dataset": dataset, "expected_partitions": len(expectedDates), "available_partitions": len(available), "missing_partitions": missing, "missing_percent": missingPct, "stale_partitions": stale, "stale_percent": stalePct, "compressed_bytes": bytes})
	}
	return out
}
func jsonHandler(w http.ResponseWriter, r *http.Request, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(value)
}
func main() {
	alertDB, err := openAlertStore(env("ALERT_DB_PATH", "../../data/alerts.sqlite"))
	if err != nil {
		log.Fatalf("open alert storage: %v", err)
	}
	defer alertDB.db.Close()
	mux := chi.NewRouter()
	alertDB.routes(mux)
	mux.Get("/healthz", func(w http.ResponseWriter, r *http.Request) { jsonHandler(w, r, map[string]string{"status": "ok"}) })
	mux.Get("/readyz", func(w http.ResponseWriter, r *http.Request) {
		d := load()
		if len(d.Observations) == 0 {
			http.Error(w, "analytical dataset unavailable", http.StatusServiceUnavailable)
			return
		}
		jsonHandler(w, r, map[string]any{"status": "ready", "observations": len(d.Observations)})
	})
	mux.Get("/api/v1/overview", func(w http.ResponseWriter, r *http.Request) {
		d := load()
		if len(d.Observations) == 0 {
			jsonHandler(w, r, map[string]any{"available": false, "reason": "No processed starter dataset found. Run `make ingest-starter`.", "pairs": 0, "observations": 0})
			return
		}
		var abs []float64
		var signed float64
		for _, o := range d.Observations {
			v := o.BasisBps
			if v < 0 {
				v = -v
			}
			abs = append(abs, v)
			signed += o.BasisBps
		}
		jsonHandler(w, r, map[string]any{"available": true, "revision": d.Revision, "as_of": d.AsOf, "pairs": len(d.Pairs), "observations": len(d.Observations), "mean_signed_bps": signed / float64(len(d.Observations)), "mean_absolute_bps": mean(abs), "series": d.Observations})
	})
	mux.Get("/api/v1/markets", func(w http.ResponseWriter, r *http.Request) {
		d := load()
		jsonHandler(w, r, map[string]any{"items": summarizePairs(loadRegistry(), d.Observations), "total": len(loadRegistry())})
	})
	mux.Get("/api/v1/instruments", func(w http.ResponseWriter, r *http.Request) {
		jsonHandler(w, r, map[string]any{"items": loadRegistry(), "total": len(loadRegistry())})
	})
	mux.Get("/api/v1/instrument-mappings", func(w http.ResponseWriter, r *http.Request) {
		jsonHandler(w, r, map[string]any{"items": loadRegistry(), "total": len(loadRegistry()), "metadata_limitation": "Current metadata candidates do not establish historical listing or mapping validity."})
	})
	mux.Get("/api/v1/coverage", func(w http.ResponseWriter, r *http.Request) {
		d := load()
		loaded := []string{}
		missing := []string{}
		if len(d.Observations) > 0 {
			loaded = append(loaded, "candles_1m")
		} else {
			missing = append(missing, "candles_1m")
		}
		if fills, ok := loadFills(); ok {
			loaded = append(loaded, "fills_spot", "fills_perp")
			_ = fills
		} else {
			missing = append(missing, "fills_spot", "fills_perp")
		}
		manifest := loadManifest()
		fillQuality := loadQualityFile(env("FILL_QUALITY_FILE", "../../data/metadata/fill-quality-report.json"))
		jsonHandler(w, r, map[string]any{"available": len(d.Observations) > 0, "revision": d.Revision, "as_of": d.AsOf, "observations": len(d.Observations), "pairs": len(d.Pairs), "method": "Synchronized completed 1-minute candle closes", "loaded_datasets": loaded, "not_ingested_datasets": missing, "partition_coverage": partitionCoverage(d, manifest), "fill_to_candle_reconciliation": fillQuality["candle_reconciliation"], "excluded_asset_classes": []string{"outcome"}, "mapping_limitation": "Current metadata snapshots do not establish historical mapping validity."})
	})
	mux.Get("/api/v1/pairs/{id}/basis", func(w http.ResponseWriter, r *http.Request) {
		id, err := url.PathUnescape(chi.URLParam(r, "id"))
		if err != nil || id == "" {
			http.Error(w, "invalid pair id", http.StatusBadRequest)
			return
		}
		d := load()
		limit := 1000
		if q := r.URL.Query().Get("limit"); q != "" {
			n, e := strconv.Atoi(q)
			if e != nil || n < 1 || n > 5000 {
				http.Error(w, "limit must be between 1 and 5000", 400)
				return
			}
			limit = n
		}
		out := make([]Observation, 0)
		for _, o := range d.Observations {
			if o.PairID == id {
				out = append(out, o)
			}
		}
		total := len(out)
		if len(out) > limit {
			out = out[len(out)-limit:]
		}
		jsonHandler(w, r, map[string]any{"items": out, "total": total, "unit": "basis points", "method": "(perpetual close / spot close - 1) * 10000"})
	})
	mux.Get("/api/v1/pairs/{id}/statistics", func(w http.ResponseWriter, r *http.Request) {
		id, err := url.PathUnescape(chi.URLParam(r, "id"))
		if err != nil || id == "" {
			http.Error(w, "invalid pair id", http.StatusBadRequest)
			return
		}
		d := load()
		stats, ok := basisStatistics(id, d.Observations)
		if !ok {
			jsonHandler(w, r, map[string]any{"available": false, "reason": "No valid basis observations are available for this pair."})
			return
		}
		jsonHandler(w, r, map[string]any{"available": true, "revision": d.Revision, "method": "Population statistics over observed synchronized candle closes; zero crossings ignore exact-zero observations", "unit": "basis points", "statistics": stats})
	})
	mux.Get("/api/v1/pairs/{id}/volume", func(w http.ResponseWriter, r *http.Request) {
		id, err := url.PathUnescape(chi.URLParam(r, "id"))
		if err != nil || id == "" {
			http.Error(w, "invalid pair id", http.StatusBadRequest)
			return
		}
		d, ok := loadFills()
		if !ok {
			jsonHandler(w, r, map[string]any{"available": false, "reason": "Crossed fill partitions have not been ingested."})
			return
		}
		limit := 5000
		if q := r.URL.Query().Get("limit"); q != "" {
			n, err := strconv.Atoi(q)
			if err != nil || n < 1 || n > 5000 {
				http.Error(w, "limit must be between 1 and 5000", 400)
				return
			}
			limit = n
		}
		items := make([]VolumeObservation, 0)
		for _, item := range d.Observations {
			if item.PairID == id {
				items = append(items, item)
			}
		}
		total := len(items)
		if total == 0 {
			jsonHandler(w, r, map[string]any{"available": false, "reason": "No crossed fills for this mapping in the selected starter window.", "revision": d.Revision})
			return
		}
		if len(items) > limit {
			items = items[len(items)-limit:]
		}
		jsonHandler(w, r, map[string]any{"available": true, "items": items, "total": total, "revision": d.Revision, "method": d.Method, "base_volume_unit": "underlying token", "quote_notional_unit": "USDC", "vwap_alignment": "same completed UTC minute; minimum three crossed executions on each leg"})
	})
	mux.Get("/api/v1/events", func(w http.ResponseWriter, r *http.Request) {
		detector := r.URL.Query().Get("detector")
		if detector == "" {
			detector = "absolute_basis_threshold"
		}
		defaults := map[string]float64{"absolute_basis_threshold": 50, "rolling_z_score": 3, "historical_percentile": 0.99, "robust_mad": 3, "rapid_expansion": 5, "rapid_contraction": 5, "unusual_volume_divergence": 3}
		threshold, supported := defaults[detector]
		if !supported {
			http.Error(w, "unsupported detector", http.StatusBadRequest)
			return
		}
		if detector != "absolute_basis_threshold" && r.URL.Query().Get("threshold_bps") != "" {
			http.Error(w, "threshold_bps is only valid for absolute_basis_threshold; use threshold for other detectors", http.StatusBadRequest)
			return
		}
		thresholdParam := "threshold"
		if detector == "absolute_basis_threshold" && r.URL.Query().Get("threshold_bps") != "" {
			thresholdParam = "threshold_bps"
		}
		if raw := r.URL.Query().Get(thresholdParam); raw != "" {
			v, err := strconv.ParseFloat(raw, 64)
			if err != nil || !finite(v) || v <= 0 || (detector == "historical_percentile" && (v <= 0.5 || v >= 1)) || (detector != "historical_percentile" && v > 10000) {
				http.Error(w, "invalid detector threshold", http.StatusBadRequest)
				return
			}
			threshold = v
		}
		minutes := 10
		if raw := r.URL.Query().Get("min_duration_minutes"); raw != "" {
			v, err := strconv.Atoi(raw)
			if err != nil || v < 1 || v > 10080 {
				http.Error(w, "min_duration_minutes must be between 1 and 10080", 400)
				return
			}
			minutes = v
		}
		lookback, err := boundedQueryInt(r, "lookback", 120, 10, 10000)
		if err != nil {
			http.Error(w, "lookback must be between 10 and 10000", http.StatusBadRequest)
			return
		}
		minHistory, err := boundedQueryInt(r, "min_history", 30, 10, 10000)
		if err != nil || minHistory > lookback {
			http.Error(w, "min_history must be between 10 and lookback", http.StatusBadRequest)
			return
		}
		d := load()
		if len(d.Observations) == 0 {
			jsonHandler(w, r, map[string]any{"available": false, "items": []DivergenceEvent{}, "reason": "No processed historical candle observations are available."})
			return
		}
		config := eventDetectorConfig{method: detector, threshold: threshold, lookback: lookback, minHistory: minHistory}
		items := detectEventsWithConfig(d.Observations, config, time.Duration(minutes)*time.Minute)
		if pairID := r.URL.Query().Get("pair_id"); pairID != "" {
			filtered := items[:0]
			for _, e := range items {
				if e.PairID == pairID {
					filtered = append(filtered, e)
				}
			}
			items = filtered
		}
		thresholdBps := any(nil)
		if detector == "absolute_basis_threshold" {
			thresholdBps = threshold
		}
		jsonHandler(w, r, map[string]any{"available": true, "items": items, "total": len(items), "revision": d.Revision, "detector": detector, "detector_threshold": threshold, "threshold_bps": thresholdBps, "min_duration_minutes": minutes, "lookback_observations": lookback, "minimum_history_observations": minHistory, "maximum_intervening_gap_minutes": 1, "method": "Each statistical baseline uses only earlier observations for the same pair; the evaluated observation is excluded. Events merge across at most one missing minute, include the final one-minute candle interval, and are right-censored at the pair's final observation.", "limitations": "Events are research filters, not trading signals. Statistical and percentile detectors require the configured prior-history minimum. Volume divergence uses candle volume, not crossed-fill volume. Starter coverage is limited to the ingested historical interval."})
	})
	mux.Get("/api/v1/sources", func(w http.ResponseWriter, r *http.Request) {
		loaded := []string{"candles_1m"}
		missing := []string{"fills_spot", "fills_perp"}
		if _, ok := loadFills(); ok {
			loaded = append(loaded, missing...)
			missing = []string{}
		}
		manifest := loadManifest()
		candleQuality := loadQualityFile(env("CANDLE_QUALITY_FILE", "../../data/metadata/quality-report.json"))
		fillQuality := loadQualityFile(env("FILL_QUALITY_FILE", "../../data/metadata/fill-quality-report.json"))
		snapshotStart, snapshotEnd := "", ""
		for _, row := range load().Observations {
			if len(row.Minute) < len("2006-01-02") {
				continue
			}
			day := row.Minute[:10]
			if snapshotStart == "" || day < snapshotStart {
				snapshotStart = day
			}
			if day > snapshotEnd {
				snapshotEnd = day
			}
		}
		jsonHandler(w, r, map[string]any{"sources": []any{map[string]any{"name": "Hydromancer Hyperliquid Reservoir", "license": "CC BY 4.0", "revision": "6b40203b4363771c26d4b1ecfda7dca92263e3d4", "available_datasets": []string{"candles_1m", "fills_spot", "fills_perp"}, "loaded_datasets": loaded, "not_ingested_datasets": missing, "snapshot_start": snapshotStart, "snapshot_end": snapshotEnd, "manifest_entries": manifest, "quality_reports": map[string]any{"candles": candleQuality, "fills": fillQuality}}}})
	})
	mux.Get("/api/v1/exports/markets", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", "attachment; filename=markets.csv")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		writer := csv.NewWriter(w)
		_ = writer.Write([]string{"asset", "spot_market", "perpetual_market", "venue", "quote", "mapping_status", "evidence"})
		for _, p := range loadRegistry() {
			_ = writer.Write([]string{csvValue(p["asset"]), csvValue(p["spot"]), csvValue(p["perp"]), csvValue(p["venue"]), csvValue(p["quote"]), csvValue(p["status"]), csvValue(p["evidence"])})
		}
		writer.Flush()
	})
	server := &http.Server{Addr: env("API_ADDR", ":8080"), Handler: headers(mux), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second}
	log.Printf("Basis Observatory API listening on %s", server.Addr)
	log.Fatal(server.ListenAndServe())
}
func mean(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	s := 0.0
	for _, x := range xs {
		s += x
	}
	return s / float64(len(xs))
}
func summarizePairs(pairs []map[string]any, observations []Observation) []map[string]any {
	byID := make(map[string][]Observation, len(pairs))
	for _, o := range observations {
		byID[o.PairID] = append(byID[o.PairID], o)
	}
	result := make([]map[string]any, 0, len(pairs))
	for _, p := range pairs {
		row := make(map[string]any, len(p)+5)
		for k, v := range p {
			row[k] = v
		}
		items := byID[fmt.Sprint(p["id"])]
		row["observations"] = len(items)
		if len(items) > 0 {
			latest := items[len(items)-1]
			row["spot_price"], row["perp_price"], row["basis_bps"], row["latest_at"] = latest.Spot, latest.Perp, latest.BasisBps, latest.Minute
			var sum float64
			for _, item := range items {
				sum += item.BasisBps
			}
			row["mean_basis_bps"] = sum / float64(len(items))
		}
		result = append(result, row)
	}
	return result
}
func csvValue(value any) string {
	s := fmt.Sprint(value)
	if s == "<nil>" {
		return ""
	}
	if len(s) > 0 && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
func boundedQueryInt(r *http.Request, key string, fallback, minimum, maximum int) (int, error) {
	raw := r.URL.Query().Get(key)
	if raw == "" {
		return fallback, nil
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value < minimum || value > maximum {
		return 0, fmt.Errorf("%s must be between %d and %d", key, minimum, maximum)
	}
	return value, nil
}
func headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		if origin := os.Getenv("CORS_ORIGIN"); origin != "" && r.Header.Get("Origin") == origin {
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		timeout := 10 * time.Second
		if strings.HasSuffix(r.URL.Path, "/replay") {
			timeout = 2 * time.Minute
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
