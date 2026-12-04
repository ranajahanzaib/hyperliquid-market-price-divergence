package main

import (
	"math"
	"sort"
	"time"
)

type DivergenceEvent struct {
	ID                  string  `json:"id"`
	PairID              string  `json:"pair_id"`
	Asset               string  `json:"asset"`
	SpotInstrument      string  `json:"spot_instrument"`
	PerpetualInstrument string  `json:"perpetual_instrument"`
	Venue               string  `json:"venue"`
	Start               string  `json:"start"`
	PeakAt              string  `json:"peak_at"`
	End                 string  `json:"end"`
	PeakBasisBps        float64 `json:"peak_basis_bps"`
	MeanBasisBps        float64 `json:"mean_basis_bps"`
	DurationMinutes     float64 `json:"duration_minutes"`
	Classification      string  `json:"classification"`
	SpotVolume          float64 `json:"spot_volume"`
	PerpetualVolume     float64 `json:"perpetual_volume"`
	DetectionMethod     string  `json:"detection_method"`
	ThresholdBps        float64 `json:"threshold_bps"`
	RightCensored       bool    `json:"right_censored"`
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
		var episode []Observation
		flush := func() {
			if len(episode) == 0 {
				return
			}
			start, _ := time.Parse(time.RFC3339, episode[0].Minute)
			end, _ := time.Parse(time.RFC3339, episode[len(episode)-1].Minute)
			// A candle close is available at its timestamp; include its one-minute interval.
			duration := end.Sub(start) + time.Minute
			if duration >= minDuration {
				var sum, spotVol, perpVol float64
				peak := episode[0]
				for _, row := range episode {
					sum += row.BasisBps
					spotVol += row.SpotVolume
					perpVol += row.PerpVolume
					if math.Abs(row.BasisBps) > math.Abs(peak.BasisBps) {
						peak = row
					}
				}
				classification := "premium"
				if peak.BasisBps < 0 {
					classification = "discount"
				}
				id := pairID + "-" + episode[0].Minute
				events = append(events, DivergenceEvent{ID: id, PairID: pairID, Asset: episode[0].Asset, SpotInstrument: episode[0].SpotCoin, PerpetualInstrument: episode[0].PerpCoin, Venue: episode[0].Venue, Start: episode[0].Minute, PeakAt: peak.Minute, End: episode[len(episode)-1].Minute, PeakBasisBps: peak.BasisBps, MeanBasisBps: sum / float64(len(episode)), DurationMinutes: duration.Minutes(), Classification: classification, SpotVolume: spotVol, PerpetualVolume: perpVol, DetectionMethod: "absolute_basis_threshold", ThresholdBps: thresholdBps, RightCensored: episode[len(episode)-1].Minute == pairEnd})
			}
			episode = nil
		}
		for _, row := range rows {
			if math.Abs(row.BasisBps) < thresholdBps {
				flush()
				continue
			}
			if len(episode) > 0 {
				prev, _ := time.Parse(time.RFC3339, episode[len(episode)-1].Minute)
				current, _ := time.Parse(time.RFC3339, row.Minute)
				// Allow one missing minute within an episode; larger gaps split it.
				if current.Sub(prev) > 2*time.Minute {
					flush()
				}
			}
			episode = append(episode, row)
		}
		flush()
	}
	sort.Slice(events, func(i, j int) bool {
		if events[i].Start == events[j].Start {
			return events[i].PairID < events[j].PairID
		}
		return events[i].Start > events[j].Start
	})
	return events
}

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
