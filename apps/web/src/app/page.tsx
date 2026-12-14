"use client";
import ReactECharts from "echarts-for-react";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Bell,
  BookOpen,
  ChevronDown,
  CircleHelp,
  Clock3,
  Database,
  Download,
  Gauge,
  LayoutDashboard,
  Menu,
  Moon,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { MonitoringSystemPage } from "./monitoring-system";

type Obs = {
  minute: string;
  pair_id: string;
  asset: string;
  venue: string;
  spot_coin: string;
  perp_coin: string;
  spot: number;
  perp: number;
  basis: number;
  basis_bps: number;
  spot_volume: number;
  perp_volume: number;
};
type Overview = {
  available: boolean;
  reason?: string;
  revision?: string;
  as_of?: string;
  pairs: number;
  observations: number;
  mean_signed_bps?: number;
  mean_absolute_bps?: number;
  series?: Obs[];
};
type Pair = {
  id: string;
  asset: string;
  spot: string;
  perp: string;
  venue: string;
  quote: string;
  status: string;
  spot_price?: number;
  perp_price?: number;
  basis_bps?: number;
  mean_basis_bps?: number;
  observations: number;
};
type VolumeRow = {
  minute: string;
  pair_id: string;
  asset: string;
  spot_execution_count: number;
  spot_base_quantity: number;
  spot_quote_notional_usdc: number;
  spot_vwap: number | null;
  perp_execution_count: number;
  perp_base_quantity: number;
  perp_quote_notional_usdc: number;
  perp_vwap: number | null;
  volume_ratio_perp_to_spot: number | null;
  vwap_basis_bps: number | null;
};
type VolumeData = {
  available: boolean;
  reason?: string;
  method?: string;
  items?: VolumeRow[];
  total?: number;
};
type DivergenceEvent = {
  id: string;
  pair_id: string;
  asset: string;
  spot_instrument: string;
  perpetual_instrument: string;
  venue: string;
  start: string;
  peak_at: string;
  end: string;
  peak_basis_bps: number;
  mean_basis_bps: number;
  duration_minutes: number;
  classification: string;
  spot_volume: number;
  perpetual_volume: number;
  detection_method: string;
  threshold_bps: number;
  right_censored: boolean;
};
type EventData = {
  available: boolean;
  reason?: string;
  items?: DivergenceEvent[];
  threshold_bps?: number;
  min_duration_minutes?: number;
  method?: string;
  limitations?: string;
};
type BasisStats = {
  pair_id: string;
  observations: number;
  mean_basis_bps: number;
  median_basis_bps: number;
  min_basis_bps: number;
  max_basis_bps: number;
  stddev_basis_bps: number;
  mean_absolute_basis_bps: number;
  rms_basis_bps: number;
  premium_percent: number;
  discount_percent: number;
  zero_crossings: number;
  p10_basis_bps: number;
  p25_basis_bps: number;
  p50_basis_bps: number;
  p75_basis_bps: number;
  p90_basis_bps: number;
  p95_basis_bps: number;
  p99_basis_bps: number;
};
const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";
const nav = [
  {
    group: "RESEARCH",
    items: [
      ["Overview", LayoutDashboard],
      ["Market Explorer", Table2],
      ["Basis Terminal", Activity],
      ["Divergence Events", Gauge],
      ["Volume Intelligence", BarChart3],
      ["Cross-Venue Comparison", Activity],
      ["Statistical Lab", BarChart3],
    ] as const,
  },
  {
    group: "MONITORING",
    items: [
      ["Alert Rules", Bell],
      ["Historical Alert Feed", Clock3],
      ["Watchlist", ShieldCheck],
    ] as const,
  },
  {
    group: "SYSTEM",
    items: [
      ["Instrument Registry", Database],
      ["Data Coverage", Activity],
      ["Data Sources", Database],
      ["Methodology", BookOpen],
      ["Settings", Settings2],
    ] as const,
  },
];
const fmt = (n: number, d = 2) =>
  new Intl.NumberFormat("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  }).format(n);
const formatUTC = (value: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "medium",
    hour12: false,
  }).format(new Date(value)) + " UTC";

function summarizeRows(rows: Obs[], pairId: string): BasisStats | null {
  const values = rows.map((row) => row.basis_bps).filter(Number.isFinite);
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const quantile = (fraction: number) =>
    sorted[Math.max(0, Math.ceil(fraction * n) - 1)];
  const mean = sorted.reduce((sum, value) => sum + value, 0) / n;
  const median = n % 2
    ? sorted[Math.floor(n / 2)]
    : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const variance = sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n;
  let premium = 0;
  let discount = 0;
  let zeroCrossings = 0;
  let previousSign = 0;
  for (const value of values) {
    const sign = Math.sign(value);
    if (sign > 0) premium++;
    if (sign < 0) discount++;
    if (sign && previousSign && sign !== previousSign) zeroCrossings++;
    if (sign) previousSign = sign;
  }
  const squareMean = sorted.reduce((sum, value) => sum + value * value, 0) / n;
  return {
    pair_id: pairId,
    observations: n,
    mean_basis_bps: mean,
    median_basis_bps: median,
    min_basis_bps: sorted[0],
    max_basis_bps: sorted[n - 1],
    stddev_basis_bps: Math.sqrt(variance),
    mean_absolute_basis_bps: sorted.reduce((sum, value) => sum + Math.abs(value), 0) / n,
    rms_basis_bps: Math.sqrt(squareMean),
    premium_percent: (premium / n) * 100,
    discount_percent: (discount / n) * 100,
    zero_crossings: zeroCrossings,
    p10_basis_bps: quantile(0.1),
    p25_basis_bps: quantile(0.25),
    p50_basis_bps: median,
    p75_basis_bps: quantile(0.75),
    p90_basis_bps: quantile(0.9),
    p95_basis_bps: quantile(0.95),
    p99_basis_bps: quantile(0.99),
  };
}

function csvCell(value: string | number) {
  const text = String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

export default function Home() {
  const [page, setPage] = useState("Overview"),
    [overview, setOverview] = useState<Overview | null>(null),
    [pairs, setPairs] = useState<Pair[]>([]),
    [selected, setSelected] = useState(""),
    [query, setQuery] = useState(""),
    [light, setLight] = useState(false),
    [mobile, setMobile] = useState(false),
    [unit, setUnit] = useState<"bps" | "%" | "absolute">("bps"),
    [volume, setVolume] = useState<VolumeData | null>(null),
    [events, setEvents] = useState<EventData | null>(null),
    [eventThreshold, setEventThreshold] = useState("50"),
    [selectedEventId, setSelectedEventId] = useState(""),
    [startDate, setStartDate] = useState(""),
    [endDate, setEndDate] = useState(""),
    [asOf, setAsOf] = useState(""),
    [venueFilter, setVenueFilter] = useState(""),
    [quoteFilter, setQuoteFilter] = useState(""),
    [paletteOpen, setPaletteOpen] = useState(false),
    [paletteQuery, setPaletteQuery] = useState(""),
    [paletteIndex, setPaletteIndex] = useState(0),
    [urlReady, setUrlReady] = useState(false),
    [copyStatus, setCopyStatus] = useState("");
  const paletteInputRef = useRef<HTMLInputElement>(null);
  const basisChartRef = useRef<ReactECharts | null>(null);
  const pageNames = useMemo<Set<string>>(
    () => new Set(nav.flatMap((group) => group.items.map(([label]) => label))),
    [],
  );
  useEffect(() => {
    const restoreFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const requestedPage = params.get("page");
      setPage(requestedPage && pageNames.has(requestedPage) ? requestedPage : "Overview");
      setSelected(params.get("pair") ?? "");
      setStartDate(params.get("from") ?? "");
      setEndDate(params.get("to") ?? "");
      setAsOf(params.get("asof") ?? "");
      setVenueFilter(params.get("venue") ?? "");
      setQuoteFilter(params.get("quote") ?? "");
      setQuery(params.get("q") ?? "");
      const requestedUnit = params.get("unit");
      setUnit(requestedUnit === "bps" || requestedUnit === "%" || requestedUnit === "absolute" ? requestedUnit : "bps");
      setEventThreshold(params.get("threshold") ?? "50");
      setUrlReady(true);
    };
    restoreFromUrl();
    window.addEventListener("popstate", restoreFromUrl);
    return () => window.removeEventListener("popstate", restoreFromUrl);
  }, [pageNames]);
  useEffect(() => {
    if (!urlReady) return;
    const params = new URLSearchParams();
    if (page !== "Overview") params.set("page", page);
    if (selected) params.set("pair", selected);
    if (startDate) params.set("from", startDate);
    if (endDate) params.set("to", endDate);
    if (asOf) params.set("asof", asOf);
    if (venueFilter) params.set("venue", venueFilter);
    if (quoteFilter) params.set("quote", quoteFilter);
    if (query) params.set("q", query);
    if (unit !== "bps") params.set("unit", unit);
    if (eventThreshold !== "50") params.set("threshold", eventThreshold);
    const search = params.toString();
    const nextUrl = `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [urlReady, page, selected, startDate, endDate, asOf, venueFilter, quoteFilter, query, unit, eventThreshold]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = !!target?.closest("input,select,textarea,[contenteditable='true']");
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (event.key === "Escape" && paletteOpen) {
        setPaletteOpen(false);
        return;
      }
      if (editing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/") {
        event.preventDefault();
        setPaletteOpen(true);
      } else if (event.key === "?") {
        event.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen]);
  useEffect(() => {
    if (paletteOpen) {
      setPaletteQuery("");
      setPaletteIndex(0);
      requestAnimationFrame(() => paletteInputRef.current?.focus());
    }
  }, [paletteOpen]);
  useEffect(() => {
    fetch(`${api}/api/v1/overview`)
      .then((r) => r.json())
      .then(setOverview)
      .catch(() =>
        setOverview({
          available: false,
          reason:
            "API unavailable. Start the local API to query processed research data.",
          pairs: 0,
          observations: 0,
        }),
      );
    fetch(`${api}/api/v1/markets`)
      .then((r) => r.json())
      .then((d) => setPairs(d.items ?? []))
      .catch(() => {});
  }, []);
  const rows = overview?.series ?? [];
  const firstDate = rows[0]?.minute.slice(0, 10) ?? "";
  const lastDate = rows.at(-1)?.minute.slice(0, 10) ?? "";
  const latestTimestamp = overview?.as_of ?? rows.at(-1)?.minute ?? "";
  const effectiveStart = startDate || firstDate;
  const effectiveEnd = endDate || lastDate;
  const effectiveAsOf = asOf || latestTimestamp.slice(0, 16);
  const dateRangeValid = !effectiveStart || !effectiveEnd || effectiveStart <= effectiveEnd;
  const asOfMillis = effectiveAsOf ? Date.parse(`${effectiveAsOf}:00Z`) : Number.POSITIVE_INFINITY;
  const filteredPairs = useMemo(
    () => pairs.filter((pair) => (!venueFilter || pair.venue === venueFilter) && (!quoteFilter || pair.quote === quoteFilter)),
    [pairs, venueFilter, quoteFilter],
  );
  const visiblePairIds = useMemo(() => new Set(filteredPairs.map((pair) => pair.id)), [filteredPairs]);
  const filteredRows = useMemo(() => {
    if (!dateRangeValid || !Number.isFinite(asOfMillis) && effectiveAsOf) return [];
    const from = effectiveStart ? Date.parse(`${effectiveStart}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
    const through = effectiveEnd ? Date.parse(`${effectiveEnd}T23:59:59.999Z`) : Number.POSITIVE_INFINITY;
    const cutoff = effectiveAsOf ? asOfMillis : Number.POSITIVE_INFINITY;
    return rows.filter((row) => {
      const minute = Date.parse(row.minute);
      return visiblePairIds.has(row.pair_id) && (!selected || row.pair_id === selected) && minute >= from && minute <= through && minute <= cutoff;
    });
  }, [rows, visiblePairIds, selected, effectiveStart, effectiveEnd, effectiveAsOf, asOfMillis, dateRangeValid]);
  useEffect(() => {
    if (selected && pairs.length && !filteredPairs.some((pair) => pair.id === selected)) setSelected("");
  }, [selected, pairs, filteredPairs]);
  const active = selected || filteredRows.at(-1)?.pair_id || "";
  const activeRows = useMemo(
    () => filteredRows.filter((x) => !active || x.pair_id === active),
    [filteredRows, active],
  );
  const activeFilterCount = Number(!!selected) + Number(!!startDate) + Number(!!endDate) + Number(!!asOf) + Number(!!venueFilter) + Number(!!quoteFilter) + Number(!!query);
  const filteredPairCount = new Set(filteredRows.map((row) => row.pair_id)).size;
  const meanSignedBps = filteredRows.length
    ? filteredRows.reduce((sum, row) => sum + row.basis_bps, 0) / filteredRows.length
    : 0;
  const meanAbsoluteBps = filteredRows.length
    ? filteredRows.reduce((sum, row) => sum + Math.abs(row.basis_bps), 0) / filteredRows.length
    : 0;
  useEffect(() => {
    if (page !== "Volume Intelligence") return;
    if (!active) {
      setVolume({ available: false, reason: "No instrument pairs match the current filters." });
      return;
    }
    let current = true;
    setVolume(null);
    fetch(`${api}/api/v1/pairs/${encodeURIComponent(active)}/volume?limit=5000`)
      .then((r) => r.json())
      .then((d) => {
        if (current) setVolume(d);
      })
      .catch(() => {
        if (current)
          setVolume({ available: false, reason: "Volume API unavailable." });
      });
    return () => {
      current = false;
    };
  }, [page, active]);
  useEffect(() => {
    if (page !== "Divergence Events") return;
    let current = true;
    setEvents(null);
    fetch(
      `${api}/api/v1/events?threshold_bps=${encodeURIComponent(eventThreshold.trim() || "50")}&min_duration_minutes=10`,
    )
      .then((r) => r.json())
      .then((d) => {
        if (current) setEvents(d);
      })
      .catch(() => {
        if (current)
          setEvents({
            available: false,
            reason: "Historical event API unavailable.",
          });
      });
    return () => {
      current = false;
    };
  }, [page, eventThreshold]);
  const formatBasis = (o: Obs) =>
    unit === "bps" ? o.basis_bps : unit === "%" ? o.basis_bps / 100 : o.basis;
  const basisOption = {
    useUTC: true,
    backgroundColor: "transparent",
    grid: { left: 56, right: 20, top: 25, bottom: 40 },
    tooltip: {
      trigger: "axis",
      backgroundColor: "#111823",
      borderColor: "#243143",
      textStyle: { color: "#e6edf5" },
      valueFormatter: (v: number) => `${fmt(v, 2)} ${unit}`,
    },
    xAxis: {
      type: "time",
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      axisLine: { lineStyle: { color: light ? "#c8d2de" : "#243143" } },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      axisLabel: {
        color: light ? "#526276" : "#8391a5",
        formatter: (v: number) => `${fmt(v, 0)}`,
      },
      splitLine: { lineStyle: { color: light ? "#dce3eb" : "#1e2938" } },
      axisLine: { show: false },
    },
    dataZoom: [
      { type: "inside", filterMode: "none" },
      {
        type: "slider",
        height: 18,
        bottom: 2,
        borderColor: "#243143",
        textStyle: { color: "#718096" },
        handleStyle: { color: "#60a5fa" },
      },
    ],
    series: [
      {
        type: "line",
        name: "Basis",
        showSymbol: false,
        lineStyle: { width: 1.7, color: "#60a5fa" },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(45,212,191,.18)" },
              { offset: 0.5, color: "rgba(45,212,191,0)" },
              { offset: 1, color: "rgba(251,113,133,.16)" },
            ],
          },
        },
        data: activeRows.map((o) => [o.minute, formatBasis(o)]),
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: "#526176", type: "dashed" },
          data: [{ yAxis: 0 }],
        },
      },
    ],
  };
  const priceOption = {
    useUTC: true,
    backgroundColor: "transparent",
    grid: { left: 56, right: 20, top: 20, bottom: 40 },
    tooltip: {
      trigger: "axis",
      backgroundColor: "#111823",
      borderColor: "#243143",
      textStyle: { color: "#e6edf5" },
    },
    legend: { textStyle: { color: light ? "#526276" : "#a0adbe" }, top: 0 },
    xAxis: {
      type: "time",
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      axisLine: { lineStyle: { color: light ? "#c8d2de" : "#243143" } },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      scale: true,
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      splitLine: { lineStyle: { color: light ? "#dce3eb" : "#1e2938" } },
    },
    dataZoom: [{ type: "inside" }, { type: "slider", height: 16, bottom: 0 }],
    series: [
      {
        name: "Spot close",
        type: "line",
        showSymbol: false,
        lineStyle: { color: "#60a5fa", width: 1.6 },
        data: activeRows.map((o) => [o.minute, o.spot]),
      },
      {
        name: "Perpetual close",
        type: "line",
        showSymbol: false,
        lineStyle: { color: "#f5b942", width: 1.6 },
        data: activeRows.map((o) => [o.minute, o.perp]),
      },
    ],
  };
  const fillRows = volume?.items ?? [];
  const visibleFillRows = fillRows.filter((row) => {
    const at = Date.parse(row.minute);
    const from = effectiveStart ? Date.parse(`${effectiveStart}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
    const through = effectiveEnd ? Date.parse(`${effectiveEnd}T23:59:59.999Z`) : Number.POSITIVE_INFINITY;
    return dateRangeValid && at >= from && at <= through && at <= asOfMillis;
  });
  const volumeOption = {
    useUTC: true,
    backgroundColor: "transparent",
    grid: { left: 58, right: 20, top: 24, bottom: 42 },
    tooltip: {
      trigger: "axis",
      backgroundColor: "#111823",
      borderColor: "#243143",
      textStyle: { color: "#e6edf5" },
      valueFormatter: (v: number) => fmt(v, 2),
    },
    legend: { textStyle: { color: light ? "#526276" : "#a0adbe" }, top: 0 },
    xAxis: {
      type: "time",
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      axisLine: { lineStyle: { color: light ? "#c8d2de" : "#243143" } },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      name: "Base quantity",
      nameTextStyle: { color: light ? "#526276" : "#8391a5" },
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      splitLine: { lineStyle: { color: light ? "#dce3eb" : "#1e2938" } },
    },
    dataZoom: [{ type: "inside" }, { type: "slider", height: 16, bottom: 0 }],
    series: [
      {
        name: "Spot crossed fills",
        type: "bar",
        itemStyle: { color: "#60a5fa" },
        data: visibleFillRows.map((o) => [o.minute, o.spot_base_quantity]),
      },
      {
        name: "Perpetual crossed fills",
        type: "bar",
        itemStyle: { color: "#f5b942" },
        data: visibleFillRows.map((o) => [o.minute, o.perp_base_quantity]),
      },
    ],
  };
  const visiblePairs = filteredPairs.filter((p) =>
    `${p.asset} ${p.spot} ${p.perp}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const latest = activeRows.at(-1);
  const change =
    activeRows.length > 1
      ? formatBasis(activeRows.at(-1)!) - formatBasis(activeRows.at(-2)!)
      : 0;
  const statValues = activeRows.map((o) => o.basis_bps).filter(Number.isFinite),
    distributionMin = statValues.length ? Math.min(...statValues) : 0,
    distributionMax = statValues.length ? Math.max(...statValues) : 0,
    distributionWidth =
      distributionMax > distributionMin
        ? (distributionMax - distributionMin) / 32
        : 1;
  const distributionBins = Array.from({ length: 32 }, (_, i) => ({
    center: distributionMin + distributionWidth * (i + 0.5),
    count: 0,
  }));
  for (const value of statValues) {
    const i = Math.min(
      31,
      Math.max(0, Math.floor((value - distributionMin) / distributionWidth)),
    );
    distributionBins[i].count++;
  }
  const distributionOption = {
    backgroundColor: "transparent",
    grid: { left: 58, right: 20, top: 20, bottom: 42 },
    tooltip: {
      trigger: "axis",
      backgroundColor: "#111823",
      borderColor: "#243143",
      textStyle: { color: "#e6edf5" },
      formatter: (params: { dataIndex: number }[]) => {
        const b = distributionBins[params[0].dataIndex];
        return `${fmt(b.center)} bps<br/>${b.count.toLocaleString()} observations`;
      },
    },
    xAxis: {
      type: "category",
      data: distributionBins.map((b) => fmt(b.center, 0)),
      name: "Basis (bps)",
      nameLocation: "middle",
      nameGap: 27,
      axisLabel: { color: light ? "#526276" : "#8391a5", interval: 3 },
      axisLine: { lineStyle: { color: light ? "#c8d2de" : "#243143" } },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      name: "Observations",
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      splitLine: { lineStyle: { color: light ? "#dce3eb" : "#1e2938" } },
    },
    series: [
      {
        type: "bar",
        name: "Observed basis",
        barMaxWidth: 24,
        data: distributionBins.map((b) => ({
          value: b.count,
          itemStyle: { color: b.center >= 0 ? "#2dd4bf" : "#fb7185" },
        })),
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: "#a0adbe", type: "dashed" },
          data: [
            {
              xAxis: distributionBins.reduce(
                (best, b, i) =>
                  Math.abs(b.center) < Math.abs(distributionBins[best].center)
                    ? i
                    : best,
                0,
              ),
            },
          ],
        },
      },
    ],
  };
  const visibleEvents = (events?.items ?? []).filter((event) => {
    const start = Date.parse(event.start);
    const end = Date.parse(event.end);
    const from = effectiveStart ? Date.parse(`${effectiveStart}T00:00:00Z`) : Number.NEGATIVE_INFINITY;
    const through = effectiveEnd ? Date.parse(`${effectiveEnd}T23:59:59.999Z`) : Number.POSITIVE_INFINITY;
    return visiblePairIds.has(event.pair_id)
      && (!selected || event.pair_id === selected)
      && dateRangeValid
      && start <= through
      && end >= from
      && Date.parse(event.end) <= asOfMillis;
  });
  const selectedEvent = visibleEvents.find((e) => e.id === selectedEventId);
  const localStatistics = summarizeRows(activeRows, active);
  const eventStart = selectedEvent ? Date.parse(selectedEvent.start) : 0,
    eventEnd = selectedEvent ? Date.parse(selectedEvent.end) : 0;
  const eventContext = selectedEvent
    ? filteredRows.filter(
        (o) =>
          o.pair_id === selectedEvent.pair_id &&
          Date.parse(o.minute) >= eventStart - 30 * 60_000 &&
          Date.parse(o.minute) <= eventEnd + 30 * 60_000,
      )
    : [];
  const eventDetailOption = {
    useUTC: true,
    backgroundColor: "transparent",
    grid: { left: 58, right: 20, top: 20, bottom: 38 },
    tooltip: {
      trigger: "axis",
      backgroundColor: "#111823",
      borderColor: "#243143",
      textStyle: { color: "#e6edf5" },
      valueFormatter: (v: number) => `${fmt(v)} bps`,
    },
    xAxis: {
      type: "time",
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      axisLine: { lineStyle: { color: light ? "#c8d2de" : "#243143" } },
    },
    yAxis: {
      type: "value",
      name: "Basis (bps)",
      axisLabel: { color: light ? "#526276" : "#8391a5" },
      splitLine: { lineStyle: { color: light ? "#dce3eb" : "#1e2938" } },
    },
    series: [
      {
        type: "line",
        name: "Observed basis",
        showSymbol: false,
        lineStyle: { width: 1.6, color: "#60a5fa" },
        data: eventContext.map((o) => [o.minute, o.basis_bps]),
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: "#a0adbe", type: "dashed" },
          data: [{ yAxis: 0 }],
        },
        markArea: selectedEvent
          ? {
              silent: true,
              itemStyle: { color: "rgba(245,185,66,.12)" },
              data: [
                [{ xAxis: selectedEvent.start }, { xAxis: selectedEvent.end }],
              ],
            }
          : undefined,
      },
    ],
  };
  const pageText: Record<string, string> = {
    "Market Explorer":
      "Compare current metadata candidates where the selected historical slice contains overlapping spot and perpetual candles.",
    "Basis Terminal":
      "Inspect synchronized completed candle closes and the resulting signed basis.",
    "Divergence Events":
      "Inspect historical episodes that exceed a configurable absolute basis threshold. Events at the data boundary are marked right-censored.",
    "Volume Intelligence":
      "Compare executed activity using crossed fills, normalized to compatible units.",
    "Cross-Venue Comparison":
      "Only native Hyperliquid perpetual fills are included in this starter slice; other venue partitions are not processed.",
    "Statistical Lab":
      "Explore the observed basis distribution and descriptive statistics for a selected mapped pair.",
    "Alert Rules":
      "Historical alert rule storage and replay are not implemented yet.",
    "Historical Alert Feed":
      "No historical alert replay is generated by the current API.",
    Watchlist: "Persisted watchlists are not implemented yet.",
    "Instrument Registry":
      "Inspect accepted and unresolved mappings with their evidence and validity.",
    "Data Coverage":
      "Use the coverage API for current starter partition and dataset coverage details.",
    "Data Sources":
      "Use the sources API for loaded datasets, revision, license, and snapshot details.",
    Methodology:
      "Definitions, alignment rules, and limitations used in every comparison.",
    Settings: "Configure research defaults and presentation preferences.",
  };
  const exportCsv = () => {
    const pairById = new Map(pairs.map((pair) => [pair.id, pair]));
    const header = ["minute_utc", "pair_id", "asset", "spot_market", "perpetual_market", "venue", "quote", "spot_close", "perpetual_close", "basis", "basis_bps"];
    const lines = [header, ...filteredRows.map((row) => {
      const pair = pairById.get(row.pair_id);
      return [row.minute, row.pair_id, row.asset, row.spot_coin, row.perp_coin, row.venue, pair?.quote ?? "", row.spot, row.perp, row.basis, row.basis_bps];
    })].map((line) => line.map(csvCell).join(","));
    const blob = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `basis-observations-${effectiveStart || "start"}-${effectiveEnd || "end"}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  const exportChartPng = () => {
    const chart = basisChartRef.current?.getEchartsInstance();
    if (!chart) return;
    const anchor = document.createElement("a");
    anchor.href = chart.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: light ? "#ffffff" : "#101721" });
    anchor.download = `basis-${active || "market"}.png`;
    anchor.click();
  };
  const copyShareableUrl = async () => {
    const shareUrl = window.location.href;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyStatus("Share link copied");
    } catch {
      window.prompt("Copy this shareable URL", shareUrl);
      setCopyStatus("Share URL ready to copy");
    }
    window.setTimeout(() => setCopyStatus(""), 2500);
  };
  const resetGlobalFilters = () => {
    setPage("Overview");
    setSelected("");
    setStartDate("");
    setEndDate("");
    setAsOf("");
    setVenueFilter("");
    setQuoteFilter("");
    setQuery("");
    setUnit("bps");
    setEventThreshold("50");
  };
  const commandItems = [
    ...nav.flatMap((group) => group.items.map(([label]) => ({
      label: `Go to ${label}`,
      run: () => setPage(label),
    }))),
    { label: "Export filtered dataset as CSV", run: exportCsv },
    ...(page === "Overview" || page === "Basis Terminal" ? [{ label: "Export basis chart as PNG", run: exportChartPng }] : []),
    { label: "Copy shareable URL", run: copyShareableUrl },
    { label: "Reset analytical filters", run: resetGlobalFilters },
    { label: "Toggle light and dark theme", run: () => setLight((value) => !value) },
  ];
  const matchingCommands = commandItems.filter((item) => item.label.toLowerCase().includes(paletteQuery.toLowerCase()));
  const runCommand = (index: number) => {
    const command = matchingCommands[index];
    if (!command) return;
    command.run();
    setPaletteOpen(false);
  };
  return (
    <main className={light ? "shell light" : "shell"}>
      <aside className={mobile ? "sidebar open" : "sidebar"}>
        <div className="brand">
          <div className="brandMark">
            <Activity size={18} />
          </div>
          <div>
            <b>Basis Observatory</b>
            <small>MARKET RESEARCH</small>
          </div>
          <button
            className="iconButton mobileClose"
            onClick={() => setMobile(false)}
            aria-label="Close navigation"
          >
            <X size={17} />
          </button>
        </div>
        <div className="workspace">
          <span className="workspaceIcon">H</span>
          <span>Hyperliquid archive</span>
          <ChevronDown size={14} />
        </div>
        <nav>
          {nav.map((group) => (
            <section key={group.group} className="navGroup">
              <div className="navLabel">{group.group}</div>
              {group.items.map(([label, Icon]) => (
                <button
                  aria-current={page === label ? "page" : undefined}
                  className={page === label ? "navItem selected" : "navItem"}
                  key={label}
                  onClick={() => {
                    setPage(label);
                    setMobile(false);
                  }}
                >
                  <Icon size={16} />
                  <span>{label}</span>
                  {label === "Divergence Events" && (
                    <i className="navBadge">HIST</i>
                  )}
                </button>
              ))}
            </section>
          ))}
        </nav>
        <div className="sideBottom">
          <div className="datasetCard">
            <div className="datasetDot" />
            <div>
              <b>Historical snapshot</b>
              <small>Nov 18, 2025 — Nov 17, 2026</small>
            </div>
          </div>
          <button className="navItem">
            <CircleHelp size={16} />
            <span>Documentation</span>
          </button>
          <div className="userRow">
            <div className="avatar">BO</div>
            <div>
              <b>Research workspace</b>
              <small>Local environment</small>
            </div>
            <Settings2 size={16} />
          </div>
        </div>
      </aside>
      {mobile && (
        <button
          className="scrim"
          onClick={() => setMobile(false)}
          aria-label="Close menu"
        />
      )}
      <div className="mainArea">
        <header className="topbar">
          <div className="crumb">
            <button
              className="iconButton menuToggle"
              onClick={() => setMobile(true)}
              aria-label="Open navigation"
            >
              <Menu size={18} />
            </button>
            <span>Research</span>
            <span className="crumbSep">/</span>
            <b>{page}</b>
          </div>
          <div className="globalFilters" role="group" aria-label="Global analysis filters">
            <label className="globalControl">
              <span>From · UTC</span>
              <input aria-label="Start date in UTC" type="date" value={effectiveStart} onChange={(event) => setStartDate(event.target.value)} />
            </label>
            <label className="globalControl">
              <span>To · UTC</span>
              <input aria-label="End date in UTC" type="date" value={effectiveEnd} onChange={(event) => setEndDate(event.target.value)} />
            </label>
            <label className="globalControl asOfControl">
              <span>As of · UTC</span>
              <input aria-label="Historical as-of time in UTC" type="datetime-local" step={60} value={effectiveAsOf} onChange={(event) => setAsOf(event.target.value)} />
            </label>
            <label className="globalControl selectControl">
              <span>Venue</span>
              <select aria-label="Filter by perpetual venue" value={venueFilter} onChange={(event) => setVenueFilter(event.target.value)}>
                <option value="">All</option>
                {[...new Set(pairs.map((pair) => pair.venue))].sort().map((venue) => <option key={venue} value={venue}>{venue}</option>)}
              </select>
            </label>
            <label className="globalControl selectControl">
              <span>Quote</span>
              <select aria-label="Filter by quote currency" value={quoteFilter} onChange={(event) => setQuoteFilter(event.target.value)}>
                <option value="">All</option>
                {[...new Set(pairs.map((pair) => pair.quote))].sort().map((quote) => <option key={quote} value={quote}>{quote}</option>)}
              </select>
            </label>
            <button className="globalReset" onClick={resetGlobalFilters} title="Reset global analysis filters">Reset</button>
          </div>
          <div className="topActions">
            <button
              className="searchBtn"
              onClick={() => setPaletteOpen(true)}
              aria-haspopup="dialog"
            >
              <Search size={15} />
              <span>Commands</span>
              <kbd>⌘ K</kbd>
            </button>
            <button
              className="iconButton"
              onClick={() => setLight(!light)}
              aria-label="Toggle theme"
            >
              <Moon size={17} />
            </button>
          </div>
        </header>
        <div className="content">
          <div className="pageHead">
            <div>
              <div className="eyebrow">HISTORICAL MARKET MICROSTRUCTURE</div>
              <h1>{page === "Overview" ? "Market overview" : page}</h1>
              <p>
                {page === "Overview"
                  ? "Understand where perpetual closes diverged from spot across eligible candidate mappings."
                  : pageText[page]}
              </p>
            </div>
            <div className="pageControls">
              <button className="button secondary" onClick={exportCsv} disabled={!filteredRows.length}>
                <Download size={15} /> Export CSV
              </button>
              {(page === "Overview" || page === "Basis Terminal") && (
                <button className="button secondary" onClick={exportChartPng}>
                  <Download size={15} /> Chart PNG
                </button>
              )}
              <button className="button secondary" onClick={copyShareableUrl}>
                Copy link
              </button>
              <button
                className="button secondary"
                onClick={() =>
                  window.open(
                    `${api}/api/v1/exports/markets`,
                    "_blank",
                    "noopener,noreferrer",
                  )
                }
              >
                <Download size={15} /> Export mappings
              </button>
            </div>
          </div>
      <div className="filterStatus" aria-live="polite">
            {copyStatus || (!dateRangeValid ? "Start date must be on or before end date." : `${filteredRows.length.toLocaleString()} observations · ${[...new Set(filteredRows.map((row) => row.pair_id))].length} pairs in this view`)}
          </div>
          {page === "Overview" || page === "Basis Terminal" ? (
            <>
              <div className="filterbar">
                <div className="pairSelect">
                  <span className="pairToken">
                    {latest?.asset?.slice(0, 1) ?? "—"}
                  </span>
                  <select
                    value={active}
                    onChange={(e) => setSelected(e.target.value)}
                    aria-label="Select matched instrument pair"
                  >
                    <option value="">Select matched pair</option>
                    {filteredPairs.filter((pair) => rows.some((row) => row.pair_id === pair.id)).map((pair) => (
                      <option key={pair.id} value={pair.id}>{pair.asset} · {pair.spot} / {pair.perp}</option>
                    ))}
                  </select>
                  <ChevronDown size={15} />
                </div>
                <div className="filterDivider" />
                <button className="filterButton" onClick={resetGlobalFilters} aria-label="Reset global filters">
                  <SlidersHorizontal size={15} /> Filters{" "}
                  <span className="filterCount">{activeFilterCount}</span>
                </button>
                <div className="filterSpacer" />
                <span className="coverageHint">
                  <Clock3 size={14} /> Completed candle close · 1 minute
                </span>
              </div>
              {overview?.available && latest ? (
                <>
                  <div className="instrumentBar">
                    <div>
                      <span className="assetName">{latest.asset}</span>
                      <span className="venuePill">{latest.venue}</span>
                      <span className="mappingPill">
                        <ShieldCheck size={13} /> Metadata match · historical
                        validity unverified
                      </span>
                    </div>
                    <div className="prices">
                      <div>
                        <small>SPOT · {latest.spot_coin}</small>
                        <b className="spotNum">
                          ${fmt(latest.spot, latest.spot < 1 ? 5 : 2)}
                        </b>
                      </div>
                      <div>
                        <small>PERPETUAL · {latest.perp_coin}</small>
                        <b className="perpNum">
                          ${fmt(latest.perp, latest.perp < 1 ? 5 : 2)}
                        </b>
                      </div>
                    </div>
                    <div className="basisNow">
                      <small>HISTORICAL CANDLE CLOSE</small>
                      <b
                        className={
                          latest.basis_bps >= 0 ? "positive" : "negative"
                        }
                      >
                        {latest.basis_bps > 0 ? "+" : ""}
                        {fmt(formatBasis(latest))} <small>{unit}</small>
                      </b>
                      <span>
                        {latest.basis_bps >= 0
                          ? "Perpetual premium"
                          : "Perpetual discount"}
                      </span>
                    </div>
                  </div>
                  <div className="kpiGrid">
                    <Kpi
                      label="Observed pair candidates"
                      value={String(filteredPairCount)}
                      detail="Metadata mapping · overlapping candles"
                      icon={<ShieldCheck size={16} />}
                    />
                    <Kpi
                      label="Mean signed basis"
                      value={`${meanSignedBps >= 0 ? "+" : ""}${fmt(meanSignedBps)}`}
                      suffix="bps"
                      detail="Across accepted candidate observations"
                      icon={<Activity size={16} />}
                      positive={meanSignedBps >= 0}
                    />
                    <Kpi
                      label="Mean absolute basis"
                      value={fmt(meanAbsoluteBps)}
                      suffix="bps"
                      detail="Magnitude, regardless of direction"
                      icon={<Gauge size={16} />}
                    />
                    <Kpi
                      label="Observations"
                      value={filteredRows.length.toLocaleString()}
                      detail="Completed one-minute candles"
                      icon={<Database size={16} />}
                    />
                  </div>
                  <div className="chartGrid">
                    <section className="panel pricePanel">
                      <PanelHead
                        title="Spot & perpetual price"
                        subtitle="Executed market candle close · same UTC minute"
                        tag="PRICE"
                      />
                      <div className="chartLegend">
                        <span>
                          <i className="legendBlue" />
                          Spot
                        </span>
                        <span>
                          <i className="legendAmber" />
                          Perpetual
                        </span>
                        <button className="subtleButton">
                          Indexed <ChevronDown size={13} />
                        </button>
                      </div>
                      <ReactECharts
                        option={priceOption}
                        style={{ height: 280 }}
                        notMerge
                        lazyUpdate
                      />
                      <div className="chartFoot">
                        <span>
                          <i className="legendBlue" /> Spot price
                        </span>
                        <span>
                          <i className="legendAmber" /> Perpetual price
                        </span>
                        <span className="footRight">
                          {activeRows.length.toLocaleString()} matched candles
                        </span>
                      </div>
                    </section>
                    <section className="panel basisPanel">
                      <PanelHead
                        title="Historical basis"
                        subtitle="Perpetual close relative to spot close"
                        tag="BASIS"
                      />
                      <div className="chartTools">
                        <div className="segmented">
                          {(["bps", "%", "absolute"] as const).map((u) => (
                            <button
                              key={u}
                              className={unit === u ? "active" : ""}
                              onClick={() => setUnit(u)}
                            >
                              {u === "absolute" ? "Abs" : u}
                            </button>
                          ))}
                        </div>
                        <span
                          className={change >= 0 ? "delta up" : "delta down"}
                        >
                          {change >= 0 ? (
                            <ArrowUpRight size={14} />
                          ) : (
                            <ArrowDownRight size={14} />
                          )}{" "}
                          {change > 0 ? "+" : ""}
                          {fmt(change)} {unit} <small>last interval</small>
                        </span>
                      </div>
                      <ReactECharts
                        ref={basisChartRef}
                        option={basisOption}
                        style={{ height: 280 }}
                        notMerge
                        lazyUpdate
                      />
                      <div className="chartFoot">
                        <span>Basis = (perpetual ÷ spot − 1) × 10,000</span>
                        <span className="footRight">
                          {activeRows.length
                            ? new Date(
                                activeRows[0].minute,
                              ).toLocaleDateString() +
                              " — " +
                              new Date(
                                activeRows.at(-1)!.minute,
                              ).toLocaleDateString()
                            : "No observations"}
                        </span>
                      </div>
                    </section>
                    <section className="panel tablePanel">
                      <PanelHead
                        title="Market comparisons"
                        subtitle="Eligible pairs with synchronized completed candle coverage"
                        tag="UNIVERSE"
                      />
                      <div className="tableTools">
                        <label className="tableSearch">
                          <Search size={14} />
                          <input
                            id="global-search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Search asset or market"
                          />
                        </label>
                        <span className="subtleButton">
                          Latest observed values
                        </span>
                      </div>
                      <div className="tableScroll">
                        <table>
                          <thead>
                            <tr>
                              <th>INSTRUMENT</th>
                              <th>SPOT PRICE</th>
                              <th>PERPETUAL</th>
                              <th>BASIS</th>
                              <th>OBSERVATIONS</th>
                              <th>VENUE</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visiblePairs.length ? (
                              visiblePairs.map((p) => (
                                <tr
                                  key={p.id}
                                  onClick={() => {
                                    setSelected(p.id);
                                    setPage("Basis Terminal");
                                  }}
                                >
                                  <td>
                                    <span className="marketAsset">
                                      {p.asset?.slice(0, 4) ?? "—"}
                                    </span>
                                    <b>{p.asset}</b>
                                    <small>
                                      {p.spot} / {p.perp}
                                    </small>
                                  </td>
                                  <td>
                                    {p.spot_price === undefined ? (
                                      <span className="muted">No overlap</span>
                                    ) : (
                                      fmt(
                                        p.spot_price,
                                        p.spot_price < 1 ? 5 : 2,
                                      )
                                    )}
                                  </td>
                                  <td>
                                    {p.perp_price === undefined ? (
                                      <span className="muted">No overlap</span>
                                    ) : (
                                      fmt(
                                        p.perp_price,
                                        p.perp_price < 1 ? 5 : 2,
                                      )
                                    )}
                                  </td>
                                  <td>
                                    {p.basis_bps === undefined ? (
                                      <span className="muted">Unavailable</span>
                                    ) : (
                                      <span
                                        className={
                                          p.basis_bps >= 0
                                            ? "positive"
                                            : "negative"
                                        }
                                      >
                                        {p.basis_bps > 0 ? "+" : ""}
                                        {fmt(p.basis_bps)} bps
                                      </span>
                                    )}
                                  </td>
                                  <td>{p.observations.toLocaleString()}</td>
                                  <td>
                                    <span className="venuePill">{p.venue}</span>
                                  </td>
                                </tr>
                              ))
                            ) : (
                              <tr>
                                <td colSpan={6} className="emptyRow">
                                  {pairs.length
                                    ? "No instruments match your search"
                                    : "No processed pair registry available yet."}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </section>
                    <section className="panel sidePanel">
                      <PanelHead
                        title="Research notes"
                        subtitle="Data quality & interpretation"
                      />
                      <div className="noteItem">
                        <span className="noteIcon teal">
                          <ShieldCheck size={15} />
                        </span>
                        <div>
                          <b>Metadata candidate</b>
                          <p>
                            Current spot metadata shares the token identity and
                            quote unit. Historical listing validity remains
                            unverified.
                          </p>
                        </div>
                      </div>
                      <div className="noteItem">
                        <span className="noteIcon blue">
                          <Clock3 size={15} />
                        </span>
                        <div>
                          <b>Time alignment</b>
                          <p>
                            Closes are from the same completed minute; trades
                            can occur at different moments within it.
                          </p>
                        </div>
                      </div>
                      <div className="noteItem">
                        <span className="noteIcon amber">
                          <CircleHelp size={15} />
                        </span>
                        <div>
                          <b>Not executable basis</b>
                          <p>
                            Fees, slippage, funding, and transfer constraints
                            are not included.
                          </p>
                        </div>
                      </div>
                      <button
                        className="methodLink"
                        onClick={() => setPage("Methodology")}
                      >
                        Review methodology <span>→</span>
                      </button>
                    </section>
                  </div>
                </>
              ) : (
                <Unavailable
                  reason={overview?.available ? "No observations match the selected filters." : overview?.reason ?? "Processed analytical data is not available."}
                />
              )}
            </>
          ) : page === "Statistical Lab" ? (
            <>
              {overview === null ? (
                <div className="emptyState">
                  <div className="emptyIcon">
                    <BarChart3 size={23} />
                  </div>
                  <h2>Loading descriptive statistics</h2>
                  <p>
                    Summarizing observed synchronized candle basis for the
                    selected pair.
                  </p>
                </div>
              ) : localStatistics ? (
                <>
                  <div className="filterbar">
                    <div className="pairSelect">
                      <span className="pairToken">
                        {activeRows.at(-1)?.asset?.slice(0, 1) ?? "—"}
                      </span>
                      <select
                        value={active}
                        onChange={(e) => setSelected(e.target.value)}
                        aria-label="Select pair for statistical analysis"
                      >
                        <option value="">Select mapped pair</option>
                        {filteredPairs.filter((pair) => rows.some((row) => row.pair_id === pair.id)).map((pair) => (
                          <option key={pair.id} value={pair.id}>{pair.asset} · {pair.spot} / {pair.perp}</option>
                        ))}
                      </select>
                      <ChevronDown size={15} />
                    </div>
                    <span className="coverageHint">
                      <Database size={14} /> Observed synchronized candle closes
                      · bps
                    </span>
                  </div>
                  <div className="kpiGrid">
                    <Kpi
                      label="Observed intervals"
                      value={localStatistics.observations.toLocaleString()}
                      detail="Pair-specific valid basis observations"
                      icon={<Database size={16} />}
                    />
                    <Kpi
                      label="Mean / median"
                      value={`${fmt(localStatistics.mean_basis_bps)} / ${fmt(localStatistics.median_basis_bps)}`}
                      suffix="bps"
                      detail="Signed population moments"
                      icon={<Activity size={16} />}
                    />
                    <Kpi
                      label="Mean absolute basis"
                      value={fmt(localStatistics.mean_absolute_basis_bps)}
                      suffix="bps"
                      detail="Average divergence magnitude"
                      icon={<Gauge size={16} />}
                    />
                    <Kpi
                      label="Population volatility"
                      value={fmt(localStatistics.stddev_basis_bps)}
                      suffix="bps"
                      detail="Standard deviation over observed rows"
                      icon={<BarChart3 size={16} />}
                    />
                  </div>
                  <section className="panel pricePanel">
                    <PanelHead
                      title="Empirical basis distribution"
                      subtitle="Observed values grouped into 32 equal-width bins; bars are colored by premium or discount sign"
                      tag="HISTOGRAM"
                    />
                    <ReactECharts
                      option={distributionOption}
                      style={{ height: 360 }}
                      notMerge
                      lazyUpdate
                    />
                    <div className="chartFoot">
                      <span>
                        Zero is the premium/discount boundary · missing
                        intervals are not imputed
                      </span>
                      <span className="footRight">Filtered observed synchronized candle closes</span>
                    </div>
                  </section>
                  <section className="panel directoryPanel">
                    <PanelHead
                      title="Distribution diagnostics"
                      subtitle="Quantiles use the nearest-rank empirical definition"
                    />
                    <div className="tableScroll">
                      <table>
                        <thead>
                          <tr>
                            <th>MIN</th>
                            <th>P10</th>
                            <th>P25</th>
                            <th>P50</th>
                            <th>P75</th>
                            <th>P90</th>
                            <th>P99</th>
                            <th>MAX</th>
                            <th>PREMIUM SHARE</th>
                            <th>DISCOUNT SHARE</th>
                            <th>ZERO CROSSINGS</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td>{fmt(localStatistics.min_basis_bps)}</td>
                            <td>{fmt(localStatistics.p10_basis_bps)}</td>
                            <td>{fmt(localStatistics.p25_basis_bps)}</td>
                            <td>{fmt(localStatistics.p50_basis_bps)}</td>
                            <td>{fmt(localStatistics.p75_basis_bps)}</td>
                            <td>{fmt(localStatistics.p90_basis_bps)}</td>
                            <td>{fmt(localStatistics.p99_basis_bps)}</td>
                            <td>{fmt(localStatistics.max_basis_bps)}</td>
                            <td>
                              {fmt(localStatistics.premium_percent)}%
                            </td>
                            <td>
                              {fmt(localStatistics.discount_percent)}%
                            </td>
                            <td>
                              {localStatistics.zero_crossings.toLocaleString()}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </section>
                  <div className="chartFoot">
                    Descriptive historical statistics do not establish
                    stationarity, mean reversion, or a trading signal.
                  </div>
                </>
              ) : (
                <Unavailable
                  reason={
                    "No descriptive statistics are available for this pair."
                  }
                  title="Statistics unavailable"
                  showCommand={false}
                />
              )}
            </>
          ) : page === "Divergence Events" ? (
            <>
              {events === null ? (
                <div className="emptyState">
                  <div className="emptyIcon">
                    <Database size={23} />
                  </div>
                  <h2>Loading historical events</h2>
                  <p>
                    Evaluating the selected threshold against completed candle
                    observations.
                  </p>
                </div>
              ) : events.available ? (
                <>
                  <section className="panel directoryPanel">
                    <div className="panelHead">
                      <div>
                        <h2>Event detection controls</h2>
                        <p>
                          Absolute basis threshold with a fixed 10-minute
                          minimum duration. Consecutive observations may span
                          one missing minute.
                        </p>
                      </div>
                      <label className="selectWrap">
                        Threshold (bps)
                        <input
                          aria-label="Absolute basis threshold in basis points"
                          type="number"
                          min="0.01"
                          max="10000"
                          step="1"
                          value={eventThreshold}
                          onChange={(e) => setEventThreshold(e.target.value)}
                          style={{
                            width: 90,
                            background: "transparent",
                            border: 0,
                            outline: 0,
                          }}
                        />
                      </label>
                    </div>
                  </section>
                  <div className="kpiGrid">
                    <Kpi
                      label="Qualifying episodes"
                      value={String(visibleEvents.length ?? 0)}
                      detail={`Absolute basis ≥ ${events.threshold_bps} bps for ≥ 10 minutes`}
                      icon={<Activity size={16} />}
                    />
                    <Kpi
                      label="Premium episodes"
                      value={String(
                        visibleEvents.filter(
                          (e) => e.classification === "premium",
                        ).length ?? 0,
                      )}
                      detail="Sign at peak absolute divergence"
                      icon={<ArrowUpRight size={16} />}
                      positive
                    />
                    <Kpi
                      label="Discount episodes"
                      value={String(
                        visibleEvents.filter(
                          (e) => e.classification === "discount",
                        ).length ?? 0,
                      )}
                      detail="Sign at peak absolute divergence"
                      icon={<ArrowDownRight size={16} />}
                      positive={false}
                    />
                    <Kpi
                      label="Right-censored"
                      value={String(
                        visibleEvents.filter((e) => e.right_censored).length ??
                          0,
                      )}
                      detail="Episode reached final observed pair candle"
                      icon={<Clock3 size={16} />}
                    />
                  </div>
                  <section className="panel directoryPanel">
                    <PanelHead
                      title="Historical divergence episodes"
                      subtitle={
                        events.limitations ??
                        "Threshold events are historical research filters, not trading signals."
                      }
                      tag="UTC"
                    />
                    <div className="tableScroll">
                      <table>
                        <thead>
                          <tr>
                            <th>ASSET / PAIR</th>
                            <th>START</th>
                            <th>PEAK</th>
                            <th>PEAK BASIS</th>
                            <th>MEAN</th>
                            <th>DURATION</th>
                            <th>VOLUME (BASE)</th>
                            <th>STATUS</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleEvents.length ? (
                            visibleEvents.map((e) => (
                              <tr key={e.id}>
                                <td>
                                  <button
                                    className="subtleButton"
                                    onClick={() => setSelectedEventId(e.id)}
                                    aria-label={`Inspect ${e.asset} divergence event`}
                                  >
                                    Inspect {e.asset} →
                                  </button>
                                  <small>
                                    {e.spot_instrument} /{" "}
                                    {e.perpetual_instrument} · {e.venue}
                                  </small>
                                </td>
                                <td>{formatUTC(e.start)}</td>
                                <td>{formatUTC(e.peak_at)}</td>
                                <td
                                  className={
                                    e.classification === "premium"
                                      ? "positive"
                                      : "negative"
                                  }
                                >
                                  {e.peak_basis_bps > 0 ? "+" : ""}
                                  {fmt(e.peak_basis_bps)} bps
                                </td>
                                <td>
                                  {e.mean_basis_bps > 0 ? "+" : ""}
                                  {fmt(e.mean_basis_bps)} bps
                                </td>
                                <td>{fmt(e.duration_minutes, 0)} min</td>
                                <td>
                                  {fmt(e.spot_volume, 0)} /{" "}
                                  {fmt(e.perpetual_volume, 0)}
                                </td>
                                <td>
                                  {e.right_censored
                                    ? "Right-censored"
                                    : "Closed in observed window"}
                                </td>
                              </tr>
                            ))
                          ) : (
                            <tr>
                              <td colSpan={8} className="emptyRow">
                                No episodes match the current filters and threshold.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>
                  {selectedEvent && (
                    <section className="panel pricePanel">
                      <PanelHead
                        title={`${selectedEvent.asset} event investigation`}
                        subtitle={`Observed basis around ${formatUTC(selectedEvent.start)} · 30-minute context on either side`}
                        tag={
                          selectedEvent.right_censored
                            ? "RIGHT-CENSORED"
                            : "HISTORICAL"
                        }
                      />
                      <ReactECharts
                        option={eventDetailOption}
                        style={{ height: 320 }}
                        notMerge
                        lazyUpdate
                      />
                      <div className="chartFoot">
                        <span>
                          Event: {formatUTC(selectedEvent.start)} to{" "}
                          {formatUTC(selectedEvent.end)} · peak{" "}
                          {formatUTC(selectedEvent.peak_at)}
                        </span>
                        <span className="footRight">
                          Spot / perpetual base volume:{" "}
                          {fmt(selectedEvent.spot_volume, 0)} /{" "}
                          {fmt(selectedEvent.perpetual_volume, 0)}
                        </span>
                      </div>
                    </section>
                  )}
                  <div className="chartFoot">
                    Absolute basis threshold · synchronized completed candle
                    closes · source revision{" "}
                    {overview?.revision ?? "unavailable"}
                  </div>
                </>
              ) : (
                <Unavailable
                  reason={
                    events.reason ?? "Historical event analysis is unavailable."
                  }
                  title="Events unavailable"
                  showCommand={false}
                />
              )}
            </>
          ) : page === "Volume Intelligence" ? (
            <>
              <div className="filterbar">
                <div className="pairSelect">
                  <span className="pairToken">
                    {latest?.asset?.slice(0, 1) ?? "—"}
                  </span>
                  <select
                    value={active}
                    onChange={(e) => setSelected(e.target.value)}
                    aria-label="Select instrument pair for volume analysis"
                  >
                    <option value="">Select matched pair</option>
                    {filteredPairs.filter((pair) => rows.some((row) => row.pair_id === pair.id)).map((pair) => (
                      <option key={pair.id} value={pair.id}>{pair.asset} · {pair.spot} / {pair.perp}</option>
                    ))}
                  </select>
                  <ChevronDown size={15} />
                </div>
                <div className="filterDivider" />
                <span className="coverageHint">
                  <Activity size={14} /> Crossed executions · completed UTC
                  minutes
                </span>
              </div>
              {volume === null ? (
                <div className="emptyState">
                  <div className="emptyIcon">
                    <Database size={23} />
                  </div>
                  <h2>Loading crossed-fill aggregates</h2>
                  <p>
                    Reading this instrument’s fill series from the local API.
                  </p>
                </div>
              ) : volume.available ? (
                <>
                  <div className="kpiGrid">
                    <Kpi
                      label="Matched fill minutes"
                      value={visibleFillRows.length.toLocaleString()}
                      detail={`Filtered minutes from the latest ${fillRows.length.toLocaleString()} returned · API limit 5,000`}
                      icon={<Database size={16} />}
                    />
                    <Kpi
                      label="Spot executions"
                      value={visibleFillRows
                        .reduce((a, r) => a + r.spot_execution_count, 0)
                        .toLocaleString()}
                      detail="crossed=true; exceptional directions excluded"
                      icon={<Activity size={16} />}
                    />
                    <Kpi
                      label="Perpetual executions"
                      value={visibleFillRows
                        .reduce((a, r) => a + r.perp_execution_count, 0)
                        .toLocaleString()}
                      detail="crossed=true; exceptional directions excluded"
                      icon={<Activity size={16} />}
                    />
                    <Kpi
                      label="Combined quote notional"
                      value={fmt(
                        visibleFillRows.reduce(
                          (a, r) =>
                            a +
                            r.spot_quote_notional_usdc +
                            r.perp_quote_notional_usdc,
                          0,
                        ),
                        0,
                      )}
                      suffix="USDC"
                      detail="price × base size; not USD equivalent"
                      icon={<Gauge size={16} />}
                    />
                  </div>
                  <section className="panel pricePanel">
                    <PanelHead
                      title="Executed base quantity"
                      subtitle="Crossed fills per completed UTC minute · underlying token units"
                      tag="VOLUME"
                    />
                    <ReactECharts
                      option={volumeOption}
                      style={{ height: 340 }}
                      notMerge
                      lazyUpdate
                    />
                    <div className="chartFoot">
                      <span>
                        Units: base token · Quote: USDC · Counted trades:
                        crossed=true
                      </span>
                      <span className="footRight">
                        VWAP needs ≥3 fills per side
                      </span>
                    </div>
                  </section>
                  <section className="panel directoryPanel">
                    <PanelHead
                      title="Minute-level execution details"
                      subtitle="VWAP basis needs at least three executions on each side"
                    />
                    <div className="tableScroll">
                      <table>
                        <thead>
                          <tr>
                            <th>UTC MINUTE</th>
                            <th>SPOT QTY</th>
                            <th>SPOT USDC</th>
                            <th>SPOT FILLS</th>
                            <th>PERP QTY</th>
                            <th>PERP USDC</th>
                            <th>PERP FILLS</th>
                            <th>VWAP BASIS</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleFillRows
                            .slice(-100)
                            .reverse()
                            .map((r, i) => (
                              <tr key={`${r.minute}-${i}`}>
                                <td>{r.minute}</td>
                                <td>{fmt(r.spot_base_quantity, 4)}</td>
                                <td>{fmt(r.spot_quote_notional_usdc, 2)}</td>
                                <td>{r.spot_execution_count}</td>
                                <td>{fmt(r.perp_base_quantity, 4)}</td>
                                <td>{fmt(r.perp_quote_notional_usdc, 2)}</td>
                                <td>{r.perp_execution_count}</td>
                                <td>
                                  {r.vwap_basis_bps == null
                                    ? "—"
                                    : `${fmt(r.vwap_basis_bps)} bps`}
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </>
              ) : (
                <div className="emptyState">
                  <div className="emptyIcon">
                    <Database size={23} />
                  </div>
                  <h2>Fill data unavailable</h2>
                  <p>
                    {volume.reason ??
                      "No matched crossed-fill aggregates are available for this instrument."}
                  </p>
                  <div className="emptyCommand">
                    <code>make ingest-starter</code>
                    <span>Seven spot and native-perpetual fill partitions</span>
                  </div>
                </div>
              )}
            </>
          ) : page === "Market Explorer" || page === "Instrument Registry" ? (
            <div className="panel directoryPanel">
              <PanelHead
                title={
                  page === "Instrument Registry"
                    ? "Instrument mapping registry"
                    : "Spot/perpetual mapping candidates"
                }
                subtitle="Only HYPE @107 and canonical PURR/USDC are accepted for this slice. Other numeric spot IDs remain unresolved until dated metadata confirms their historical identity."
              />
              <label className="tableSearch">
                <Search size={14} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search asset or market"
                />
              </label>
              <div className="tableScroll">
                <table>
                  <thead>
                    <tr>
                      <th>ASSET</th>
                      <th>SPOT IDENTIFIER</th>
                      <th>PERPETUAL</th>
                      <th>VENUE</th>
                      <th>QUOTE</th>
                      <th>STATUS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePairs.length ? (
                      visiblePairs.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <b>{p.asset}</b>
                          </td>
                          <td>{p.spot}</td>
                          <td>{p.perp}</td>
                          <td>{p.venue}</td>
                          <td>{p.quote}</td>
                          <td>
                            <span
                              className={
                                p.status === "accepted"
                                  ? "mappingPill"
                                  : "mappingPill unresolved"
                              }
                            >
                              {p.status === "accepted" ? (
                                <ShieldCheck size={13} />
                              ) : (
                                <Clock3 size={13} />
                              )}
                              {p.status}
                            </span>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={6} className="emptyRow">
                          {pairs.length
                            ? "No mappings match."
                            : "Registry not built. Fetch official spot and perpetual metadata."}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : ["Alert Rules", "Historical Alert Feed", "Watchlist", "Data Coverage", "Data Sources", "Settings"].includes(page) ? (
            <MonitoringSystemPage page={page} pairs={pairs} />
          ) : page === "Methodology" ? (
            <div className="methodGrid">
              <article className="panel methodCard">
                <div className="eyebrow">01 · NORMALIZATION</div>
                <h2>Compare the same economic unit</h2>
                <p>
                  Spot identifiers are resolved through Hyperliquid spot
                  metadata into base and quote token identities. The starter
                  accepts the HYPE @107 mapping named in the brief and the
                  canonical PURR/USDC pair. Current `@index` mappings alone do
                  not prove historical identity, so other numeric spot
                  identifiers remain unresolved. Collateral is not used as a
                  proxy for quote currency.
                </p>
              </article>
              <article className="panel methodCard">
                <div className="eyebrow">02 · PRICE ALIGNMENT</div>
                <h2>Completed synchronized candles</h2>
                <p>
                  Default comparisons use the close of the same completed UTC
                  minute. Missing minutes remain missing. No future observations
                  or unlimited forward fills are used. Each candle close becomes
                  available only after its interval has ended.
                </p>
              </article>
              <article className="panel methodCard">
                <div className="eyebrow">03 · BASIS</div>
                <h2>Perpetual minus spot, in relative terms</h2>
                <p>
                  Basis in bps = (perpetual close ÷ spot close − 1) × 10,000.
                  Positive is a premium; negative is a discount. Each candle is
                  an executed market price, not an oracle or mark price.
                </p>
              </article>
              <article className="panel methodCard">
                <div className="eyebrow">04 · LIMITATIONS</div>
                <h2>Historical divergence is not arbitrage profit</h2>
                <p>
                  Historical executed prices are not necessarily simultaneously
                  executable. Low liquidity and asynchronous trading within a
                  candle can create apparent divergence. Fees, slippage,
                  funding, execution risk, and transfer constraints are
                  excluded. Present-day metadata does not prove historical
                  equivalence.
                </p>
              </article>
            </div>
          ) : (
            <Unavailable
              reason={
                pageText[page] ??
                "This analysis requires an available processed dataset and applicable configuration."
              }
              title="Analysis unavailable"
              showCommand={false}
            />
          )}
          <footer className="footer">
            <span>
              Basis Observatory <span className="footerDot">·</span> Historical
              research
            </span>
            <span>
              Source: Hydromancer Reservoir <span className="footerDot">·</span>{" "}
              CC BY 4.0
            </span>
            <span>All timestamps UTC</span>
          </footer>
        </div>
      </div>
      {paletteOpen && (
        <div className="commandScrim" onMouseDown={() => setPaletteOpen(false)}>
          <section
            className="commandDialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="command-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="command-title" className="srOnly">Command palette</h2>
            <div className="commandSearch">
              <Search size={18} />
              <input
                ref={paletteInputRef}
                value={paletteQuery}
                onChange={(event) => { setPaletteQuery(event.target.value); setPaletteIndex(0); }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") { event.preventDefault(); setPaletteIndex((index) => matchingCommands.length ? (index + 1) % matchingCommands.length : 0); }
                  if (event.key === "ArrowUp") { event.preventDefault(); setPaletteIndex((index) => matchingCommands.length ? (index - 1 + matchingCommands.length) % matchingCommands.length : 0); }
                  if (event.key === "Enter") { event.preventDefault(); runCommand(paletteIndex); }
                }}
                placeholder="Search pages and actions…"
                aria-label="Search commands"
                aria-controls="command-results"
                aria-activedescendant={matchingCommands[paletteIndex] ? `command-${paletteIndex}` : undefined}
              />
              <button onClick={() => setPaletteOpen(false)} aria-label="Close command palette">Esc</button>
            </div>
            <ul id="command-results" className="commandResults" role="listbox" aria-label="Commands">
              {matchingCommands.length ? matchingCommands.map((item, index) => (
                <li id={`command-${index}`} role="option" aria-selected={paletteIndex === index} key={item.label}>
                  <button onMouseEnter={() => setPaletteIndex(index)} onClick={() => runCommand(index)}>{item.label}</button>
                </li>
              )) : <li className="commandEmpty">No matching pages or actions</li>}
            </ul>
            <div className="commandHint">↑ ↓ Navigate <span>↵ Run</span> <span>Esc Close</span></div>
          </section>
        </div>
      )}
    </main>
  );
}
function Kpi({
  label,
  value,
  suffix,
  detail,
  icon,
  positive,
}: {
  label: string;
  value: string;
  suffix?: string;
  detail: string;
  icon: React.ReactNode;
  positive?: boolean;
}) {
  return (
    <div className="kpi">
      <div className="kpiHead">
        <span>{label}</span>
        <span className="kpiIcon">{icon}</span>
      </div>
      <div
        className={
          "kpiValue " +
          (positive === undefined ? "" : positive ? "positive" : "negative")
        }
      >
        {value}
        <small>{suffix}</small>
      </div>
      <div className="kpiDetail">{detail}</div>
    </div>
  );
}
function PanelHead({
  title,
  subtitle,
  tag,
}: {
  title: string;
  subtitle: string;
  tag?: string;
}) {
  return (
    <div className="panelHead">
      <div>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      {tag && <span className="panelTag">{tag}</span>}
    </div>
  );
}
function Unavailable({
  reason,
  title = "Historical dataset not processed",
  showCommand = true,
}: {
  reason: string;
  title?: string;
  showCommand?: boolean;
}) {
  return (
    <div className="emptyState">
      <div className="emptyIcon">
        <Database size={23} />
      </div>
      <h2>{title}</h2>
      <p>{reason}</p>
      {showCommand && (
        <>
          <div className="emptyCommand">
            <code>make ingest-starter</code>
            <span>
              Seven source days · size estimate available before download
            </span>
          </div>
          <a
            href="https://huggingface.co/datasets/Hydromancer/hyperliquid-reservoir"
            target="_blank"
            rel="noreferrer"
          >
            Inspect source dataset ↗
          </a>
        </>
      )}
    </div>
  );
}
