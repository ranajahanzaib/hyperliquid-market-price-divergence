package main

import (
	"math"
	"sort"
	"time"
)

type DivergenceEvent struct {
	ID                  string   `json:"id"`
	PairID              string   `json:"pair_id"`
	Asset               string   `json:"asset"`
	SpotInstrument      string   `json:"spot_instrument"`
	PerpetualInstrument string   `json:"perpetual_instrument"`
	Venue               string   `json:"venue"`
	Start               string   `json:"start"`
	PeakAt              string   `json:"peak_at"`
	End                 string   `json:"end"`
	PeakBasisBps        float64  `json:"peak_basis_bps"`
	MeanBasisBps        float64  `json:"mean_basis_bps"`
	DurationMinutes     float64  `json:"duration_minutes"`
	Classification      string   `json:"classification"`
	SpotVolume          float64  `json:"spot_volume"`
	PerpetualVolume     float64  `json:"perpetual_volume"`
	DetectionMethod     string   `json:"detection_method"`
	ThresholdBps        float64  `json:"threshold_bps"`
	DetectorThreshold   float64  `json:"detector_threshold"`
	ThresholdUnit       string   `json:"threshold_unit"`
	Severity            float64  `json:"severity"`
	RecoveryTimeMinutes *float64 `json:"recovery_time_minutes"`
	RightCensored       bool     `json:"right_censored"`
}

type eventDetectorConfig struct {
	method     string
	threshold  float64
	lookback   int
	minHistory int
}

type detectorObservation struct {
	observation Observation
	score       float64
}

type BasisStatistics struct {
	PairID               string  `json:"pair_id"`
	Observations         int     `json:"observations"`
	MeanBasisBps         float64 `json:"mean_basis_bps"`
	MedianBasisBps       float64 `json:"median_basis_bps"`
	MinBasisBps          float64 `json:"min_basis_bps"`
	MaxBasisBps          float64 `json:"max_basis_bps"`
	StdDevBasisBps       float64 `json:"stddev_basis_bps"`
	MeanAbsoluteBasisBps float64 `json:"mean_absolute_basis_bps"`
	RMSBasisBps          float64 `json:"rms_basis_bps"`
	PremiumPercent       float64 `json:"premium_percent"`
	DiscountPercent      float64 `json:"discount_percent"`
	ZeroCrossings        int     `json:"zero_crossings"`
	P10BasisBps          float64 `json:"p10_basis_bps"`
	P25BasisBps          float64 `json:"p25_basis_bps"`
	P50BasisBps          float64 `json:"p50_basis_bps"`
	P75BasisBps          float64 `json:"p75_basis_bps"`
	P90BasisBps          float64 `json:"p90_basis_bps"`
	P95BasisBps          float64 `json:"p95_basis_bps"`
	P99BasisBps          float64 `json:"p99_basis_bps"`
}

func detectEvents(observations []Observation, thresholdBps float64, minDuration time.Duration) []DivergenceEvent {
	return detectEventsWithConfig(observations, eventDetectorConfig{
		method: "absolute_basis_threshold", threshold: thresholdBps, lookback: 60, minHistory: 30,
	}, minDuration)
}

func detectEventsWithConfig(observations []Observation, config eventDetectorConfig, minDuration time.Duration) []DivergenceEvent {
	byPair := make(map[string][]Observation)
	for _, o := range observations {
		if o.BasisBps == o.BasisBps && !math.IsInf(o.BasisBps, 0) {
			byPair[o.PairID] = append(byPair[o.PairID], o)
		}
	}
	var events []DivergenceEvent
	for pairID, rows := range byPair {
		sort.Slice(rows, func(i, j int) bool { return rows[i].Minute < rows[j].Minute })
		if len(rows) == 0 {
			continue
		}
		pairEnd := rows[len(rows)-1].Minute
		var episode []detectorObservation
		flush := func(recoveredAt *time.Time) {
			if len(episode) == 0 {
				return
			}
			start, _ := time.Parse(time.RFC3339, episode[0].observation.Minute)
			end, _ := time.Parse(time.RFC3339, episode[len(episode)-1].observation.Minute)
			// A candle close is available at its timestamp; include its one-minute interval.
			duration := end.Sub(start) + time.Minute
			if duration >= minDuration {
				var sum, spotVol, perpVol float64
				peak := episode[0].observation
				severity := episode[0].score
				for _, evaluated := range episode {
					row := evaluated.observation
					sum += row.BasisBps
					spotVol += row.SpotVolume
					perpVol += row.PerpVolume
					if evaluated.score > severity {
						severity = evaluated.score
					}
					if math.Abs(row.BasisBps) > math.Abs(peak.BasisBps) {
						peak = row
					}
				}
				classification := "premium"
				if peak.BasisBps < 0 {
					classification = "discount"
				}
				first := episode[0].observation
				last := episode[len(episode)-1].observation
				var recovery *float64
				if recoveredAt != nil {
					minutes := recoveredAt.Sub(end).Minutes()
					recovery = &minutes
				}
				thresholdBps := 0.0
				thresholdUnit := "robust_z_score"
				if config.method == "absolute_basis_threshold" {
					thresholdBps = config.threshold
					thresholdUnit = "basis_points"
				} else if config.method == "historical_percentile" {
					thresholdUnit = "percentile"
				} else if config.method == "rapid_expansion" || config.method == "rapid_contraction" {
					thresholdUnit = "basis_points_per_minute"
				} else if config.method == "rolling_z_score" {
					thresholdUnit = "z_score"
				}
				id := pairID + "-" + first.Minute
				events = append(events, DivergenceEvent{ID: id, PairID: pairID, Asset: first.Asset, SpotInstrument: first.SpotCoin, PerpetualInstrument: first.PerpCoin, Venue: first.Venue, Start: first.Minute, PeakAt: peak.Minute, End: last.Minute, PeakBasisBps: peak.BasisBps, MeanBasisBps: sum / float64(len(episode)), DurationMinutes: duration.Minutes(), Classification: classification, SpotVolume: spotVol, PerpetualVolume: perpVol, DetectionMethod: config.method, ThresholdBps: thresholdBps, DetectorThreshold: config.threshold, ThresholdUnit: thresholdUnit, Severity: severity, RecoveryTimeMinutes: recovery, RightCensored: last.Minute == pairEnd})
			}
			episode = nil
		}
		for index, row := range rows {
			history := strictlyPriorRows(row, rows[:index])
			score, qualifies, evaluable := evaluateDetector(row, history, config)
			if !evaluable {
				flush(nil)
				continue
			}
			if !qualifies {
				current, err := time.Parse(time.RFC3339, row.Minute)
				var recoveredAt *time.Time
				if err == nil && len(episode) > 0 {
					previous, _ := time.Parse(time.RFC3339, episode[len(episode)-1].observation.Minute)
					if current.Sub(previous) <= 2*time.Minute {
						recoveredAt = &current
					}
				}
				flush(recoveredAt)
				continue
			}
			if len(episode) > 0 {
				prev, _ := time.Parse(time.RFC3339, episode[len(episode)-1].observation.Minute)
				current, _ := time.Parse(time.RFC3339, row.Minute)
				// Allow one missing minute within an episode; larger gaps split it.
				if current.Sub(prev) > 2*time.Minute {
					flush(nil)
				}
			}
			episode = append(episode, detectorObservation{observation: row, score: score})
		}
		flush(nil)
	}
	sort.Slice(events, func(i, j int) bool {
		if events[i].Start == events[j].Start {
			return events[i].PairID < events[j].PairID
		}
		return events[i].Start > events[j].Start
	})
	return events
}

func strictlyPriorRows(current Observation, candidates []Observation) []Observation {
	currentTime, err := time.Parse(time.RFC3339, current.Minute)
	if err != nil {
		return nil
	}
	priorEnd := len(candidates)
	for priorEnd > 0 {
		candidateTime, parseErr := time.Parse(time.RFC3339, candidates[priorEnd-1].Minute)
		if parseErr == nil && candidateTime.Before(currentTime) {
			break
		}
		priorEnd--
	}
	return candidates[:priorEnd]
}

func evaluateDetector(current Observation, history []Observation, config eventDetectorConfig) (float64, bool, bool) {
	if config.method == "absolute_basis_threshold" {
		score := math.Abs(current.BasisBps)
		return score, score >= config.threshold, true
	}
	if config.method == "rapid_expansion" || config.method == "rapid_contraction" {
		if len(history) == 0 {
			return 0, false, false
		}
		previous := history[len(history)-1]
		previousTime, previousErr := time.Parse(time.RFC3339, previous.Minute)
		currentTime, currentErr := time.Parse(time.RFC3339, current.Minute)
		if previousErr != nil || currentErr != nil || currentTime.Sub(previousTime) <= 0 {
			return 0, false, false
		}
		change := (math.Abs(current.BasisBps) - math.Abs(previous.BasisBps)) / currentTime.Sub(previousTime).Minutes()
		if config.method == "rapid_contraction" {
			change = -change
		}
		return change, change >= config.threshold, true
	}
	if len(history) > config.lookback {
		history = history[len(history)-config.lookback:]
	}
	if len(history) < config.minHistory {
		return 0, false, false
	}
	values := make([]float64, 0, len(history))
	for _, row := range history {
		value := row.BasisBps
		if config.method == "historical_percentile" {
			value = math.Abs(value)
		} else if config.method == "unusual_volume_divergence" {
			var ok bool
			value, ok = volumeDivergence(row)
			if !ok {
				continue
			}
		}
		if finite(value) {
			values = append(values, value)
		}
	}
	if len(values) < config.minHistory {
		return 0, false, false
	}
	currentValue := current.BasisBps
	if config.method == "historical_percentile" {
		currentValue = math.Abs(currentValue)
	} else if config.method == "unusual_volume_divergence" {
		var ok bool
		currentValue, ok = volumeDivergence(current)
		if !ok {
			return 0, false, false
		}
	}
	if config.method == "historical_percentile" {
		count := 0
		for _, value := range values {
			if value <= currentValue {
				count++
			}
		}
		rank := float64(count) / float64(len(values))
		return rank, rank >= config.threshold, true
	}
	if config.method == "rolling_z_score" {
		meanValue := mean(values)
		variance := 0.0
		for _, value := range values {
			variance += (value - meanValue) * (value - meanValue)
		}
		variance /= float64(len(values))
		stdDev := math.Sqrt(variance)
		if stdDev == 0 {
			return 0, false, false
		}
		score := math.Abs((currentValue - meanValue) / stdDev)
		return score, score >= config.threshold, true
	}
	medianValue := median(values)
	deviations := make([]float64, len(values))
	for i, value := range values {
		deviations[i] = math.Abs(value - medianValue)
	}
	mad := median(deviations)
	if mad == 0 {
		return 0, false, false
	}
	score := math.Abs(currentValue-medianValue) / (1.4826 * mad)
	return score, score >= config.threshold, true
}

func volumeDivergence(row Observation) (float64, bool) {
	if !finite(row.SpotVolume) || !finite(row.PerpVolume) || row.SpotVolume <= 0 || row.PerpVolume <= 0 {
		return 0, false
	}
	return math.Abs(math.Log(row.PerpVolume) - math.Log(row.SpotVolume)), true
}

func median(values []float64) float64 {
	if len(values) == 0 {
		return 0
	}
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	middle := len(sorted) / 2
	if len(sorted)%2 == 0 {
		return (sorted[middle-1] + sorted[middle]) / 2
	}
	return sorted[middle]
}

func finite(value float64) bool { return !math.IsNaN(value) && !math.IsInf(value, 0) }

func basisStatistics(pairID string, observations []Observation) (BasisStatistics, bool) {
	values := make([]float64, 0)
	var sum, absSum, squareSum float64
	premium, discount, crossings := 0, 0, 0
	previousSign := 0
	for _, o := range observations {
		if o.PairID != pairID || math.IsNaN(o.BasisBps) || math.IsInf(o.BasisBps, 0) {
			continue
		}
		v := o.BasisBps
		values = append(values, v)
		sum += v
		absSum += math.Abs(v)
		squareSum += v * v
		sign := 0
		if v > 0 {
			sign = 1
			premium++
		} else if v < 0 {
			sign = -1
			discount++
		}
		if sign != 0 && previousSign != 0 && sign != previousSign {
			crossings++
		}
		if sign != 0 {
			previousSign = sign
		}
	}
	if len(values) == 0 {
		return BasisStatistics{}, false
	}
	sort.Float64s(values)
	n := float64(len(values))
	meanV := sum / n
	var variance float64
	for _, v := range values {
		variance += (v - meanV) * (v - meanV)
	}
	variance /= n
	quantile := func(q float64) float64 {
		idx := int(math.Ceil(q*float64(len(values)))) - 1
		if idx < 0 {
			idx = 0
		}
		if idx >= len(values) {
			idx = len(values) - 1
		}
		return values[idx]
	}
	median := quantile(.5)
	if len(values)%2 == 0 {
		median = (values[len(values)/2-1] + values[len(values)/2]) / 2
	}
	return BasisStatistics{PairID: pairID, Observations: len(values), MeanBasisBps: meanV, MedianBasisBps: median, MinBasisBps: values[0], MaxBasisBps: values[len(values)-1], StdDevBasisBps: math.Sqrt(variance), MeanAbsoluteBasisBps: absSum / n, RMSBasisBps: math.Sqrt(squareSum / n), PremiumPercent: float64(premium) / n * 100, DiscountPercent: float64(discount) / n * 100, ZeroCrossings: crossings, P10BasisBps: quantile(.1), P25BasisBps: quantile(.25), P50BasisBps: median, P75BasisBps: quantile(.75), P90BasisBps: quantile(.9), P95BasisBps: quantile(.95), P99BasisBps: quantile(.99)}, true
}
