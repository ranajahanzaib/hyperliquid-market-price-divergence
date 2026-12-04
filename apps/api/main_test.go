package main

import (
	"net/url"
	"testing"
	"time"
)

func TestSummarizePairsUsesObservedRowsOnly(t *testing.T) {
	pairs := []map[string]any{{"id": "hype-spot-hyperliquid", "asset": "HYPE"}, {"id": "no-observations", "asset": "NONE"}}
	observations := []Observation{{PairID: "hype-spot-hyperliquid", Minute: "2025-11-18T00:01:00Z", Spot: 10, Perp: 10.1, BasisBps: 100}}
	result := summarizePairs(pairs, observations)
	if len(result) != 2 {
		t.Fatalf("got %d rows, want 2", len(result))
	}
	if got := result[0]["basis_bps"]; got != 100.0 {
		t.Fatalf("latest basis = %v, want 100", got)
	}
	if got := result[1]["observations"]; got != 0 {
		t.Fatalf("empty pair count = %v, want 0", got)
	}
	if _, exists := result[1]["basis_bps"]; exists {
		t.Fatal("must not fabricate a basis for an unobserved pair")
	}
}

func TestCSVFormulaGuard(t *testing.T) {
	for _, input := range []string{"=1+1", "+SUM(A1:A2)", "-42", "@107"} {
		if got := csvValue(input); got == input {
			t.Fatalf("formula-like value %q was not escaped", input)
		}
	}
	if got := csvValue("HYPE"); got != "HYPE" {
		t.Fatalf("ordinary value changed: %q", got)
	}
}

func TestDetectEventsMergesShortGapAndMarksRightCensoring(t *testing.T) {
	rows := []Observation{
		{Minute: "2025-11-18T00:00:00Z", PairID: "p", Asset: "A", BasisBps: 60},
		{Minute: "2025-11-18T00:01:00Z", PairID: "p", Asset: "A", BasisBps: 80},
		{Minute: "2025-11-18T00:03:00Z", PairID: "p", Asset: "A", BasisBps: 70},
		{Minute: "2025-11-18T00:04:00Z", PairID: "p", Asset: "A", BasisBps: 0},
	}
	events := detectEvents(rows, 50, 4*time.Minute)
	if len(events) != 1 {
		t.Fatalf("events=%d, want 1", len(events))
	}
	e := events[0]
	if e.DurationMinutes != 4 {
		t.Fatalf("duration=%v, want 4", e.DurationMinutes)
	}
	if e.PeakBasisBps != 80 || e.Classification != "premium" {
		t.Fatalf("unexpected peak/classification: %+v", e)
	}
	if e.RightCensored {
		t.Fatal("event ended before final pair observation; should not be censored")
	}
}

func TestDetectEventsRightCensorsBoundaryEpisodeAndAppliesDuration(t *testing.T) {
	rows := []Observation{{Minute: "2025-11-18T00:00:00Z", PairID: "p", BasisBps: -60}, {Minute: "2025-11-18T00:01:00Z", PairID: "p", BasisBps: -70}}
	if got := detectEvents(rows, 50, 3*time.Minute); len(got) != 0 {
		t.Fatalf("short event count=%d, want 0", len(got))
	}
	got := detectEvents(rows, 50, 2*time.Minute)
	if len(got) != 1 || !got[0].RightCensored || got[0].Classification != "discount" {
		t.Fatalf("unexpected boundary event: %+v", got)
	}
}

func TestBasisStatistics(t *testing.T) {
	rows := []Observation{{PairID: "p", BasisBps: -100}, {PairID: "p", BasisBps: 0}, {PairID: "p", BasisBps: 100}, {PairID: "other", BasisBps: 999}}
	s, ok := basisStatistics("p", rows)
	if !ok {
		t.Fatal("expected stats")
	}
	if s.Observations != 3 || s.MeanBasisBps != 0 || s.MeanAbsoluteBasisBps != 200.0/3 || s.ZeroCrossings != 1 {
		t.Fatalf("unexpected stats: %+v", s)
	}
}

func TestBasisStatisticsEvenMedian(t *testing.T) {
	rows := []Observation{{PairID: "p", BasisBps: 1}, {PairID: "p", BasisBps: 3}}
	s, ok := basisStatistics("p", rows)
	if !ok || s.MedianBasisBps != 2 {
		t.Fatalf("median=%v, available=%v, want 2", s.MedianBasisBps, ok)
	}
}

func TestBasisStatisticsWithEncodedPairID(t *testing.T) {
	rows := []Observation{
		{PairID: "purr-purr/usdc-hyperliquid", BasisBps: 12.5},
		{PairID: "hype-@107-hyperliquid", BasisBps: -4.0},
	}
	for _, encoded := range []string{"purr-purr%2Fusdc-hyperliquid", "hype-%40107-hyperliquid"} {
		id, err := url.PathUnescape(encoded)
		if err != nil {
			t.Fatalf("unescape %q: %v", encoded, err)
		}
		if _, ok := basisStatistics(id, rows); !ok {
			t.Fatalf("expected stats for %q (%q)", encoded, id)
		}
	}
}
