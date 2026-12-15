"use client";

import ReactECharts from "echarts-for-react";
import { useEffect, useMemo, useState } from "react";
import { autocorrelation, contiguousPairs, empiricalCdf, estimateMeanReversion, kaplanMeier, sampleQuantile, type TimedBasis } from "../lib/research-analytics";

type BasisRow = TimedBasis & {
  pair_id: string;
  asset: string;
  venue: string;
  spot_coin: string;
  perp_coin: string;
  basis: number;
  spot_volume: number;
  perp_volume: number;
};
type PairRow = {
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
type FillRow = {
  minute: string;
  pair_id: string;
  asset: string;
  spot_execution_count: number;
  spot_base_quantity: number;
  spot_quote_notional_usdc: number;
  spot_vwap: number | null;
  spot_largest_execution?: number;
  spot_mean_execution_size?: number | null;
  spot_p50_execution_size?: number | null;
  spot_p90_execution_size?: number | null;
  spot_p99_execution_size?: number | null;
  perp_execution_count: number;
  perp_base_quantity: number;
  perp_quote_notional_usdc: number;
  perp_vwap: number | null;
  perp_largest_execution?: number;
  perp_mean_execution_size?: number | null;
  perp_p50_execution_size?: number | null;
  perp_p90_execution_size?: number | null;
  perp_p99_execution_size?: number | null;
  volume_ratio_perp_to_spot: number | null;
  vwap_basis_bps: number | null;
};

const axis = (light: boolean) => ({
  axisLabel: { color: light ? "#526276" : "#a0adbe" },
  axisLine: { lineStyle: { color: light ? "#c8d2de" : "#334155" } },
  splitLine: { lineStyle: { color: light ? "#e2e8f0" : "#243143" } },
});
const colors = { spot: "#60a5fa", perp: "#f5b942", positive: "#2dd4bf", negative: "#fb7185", neutral: "#a78bfa" };
const tooltip = { backgroundColor: "#111823", borderColor: "#334155", textStyle: { color: "#e6edf5" } };
const apiRoot = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";

function Panel({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return <section className="panel researchPanel"><header className="researchPanelHead"><div><h2>{title}</h2><p>{subtitle}</p></div></header>{children}</section>;
}

function Sparkline({ values }: { values: number[] }) {
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return <span className="muted">—</span>;
  const min = Math.min(...finite), max = Math.max(...finite), span = max - min || 1;
  const points = finite.map((value, index) => `${(index / (finite.length - 1)) * 100},${30 - ((value - min) / span) * 26}`).join(" ");
  return <svg role="img" aria-label="Recent basis sparkline" viewBox="0 0 100 32" preserveAspectRatio="none" className="marketSparkline"><polyline points={points} fill="none" stroke={finite.at(-1)! >= 0 ? colors.positive : colors.negative} strokeWidth="2" vectorEffect="non-scaling-stroke" /></svg>;
}

type MarketMetric = "absoluteBasis" | "observations" | "volatility";
type MarketSort = "asset" | "basis" | "mean" | "max" | "volatility" | "spotVolume" | "perpVolume" | "ratio" | "coverage";
const marketColumns = [
  ["asset", "Asset"], ["spot", "Spot pair"], ["perp", "Perpetual"], ["venue", "Venue"], ["quote", "Quote"],
  ["spotPrice", "Spot price"], ["perpPrice", "Perpetual price"], ["basisPercent", "Basis %"], ["basis", "Basis bps"],
  ["mean", "Mean basis"], ["max", "Max divergence"], ["volatility", "Basis volatility"], ["spotVolume", "Spot volume"],
  ["perpVolume", "Perpetual volume"], ["ratio", "Volume ratio"], ["coverage", "Coverage"], ["sparkline", "Recent basis"],
  ["watchlist", "Watchlist"],
] as const;

export function MarketExplorerWorkspace({ pairs, rows, query, onQueryChange, light, onOpenPair }: { pairs: PairRow[]; rows: BasisRow[]; query: string; onQueryChange: (query: string) => void; light: boolean; onOpenPair: (id: string) => void }) {
  const [sort, setSort] = useState<MarketSort>("asset");
  const [descending, setDescending] = useState(false);
  const [page, setPage] = useState(0);
  const [metric, setMetric] = useState<MarketMetric>("absoluteBasis");
  const [pageSize, setPageSize] = useState(25);
  const [columns, setColumns] = useState<string[]>(marketColumns.map(([id]) => id));
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [watchlistId, setWatchlistId] = useState("");
  const [watchlistMessage, setWatchlistMessage] = useState("");
  const [watchOnly, setWatchOnly] = useState(false);
  useEffect(() => {
    let live = true;
    fetch(`${apiRoot}/api/v1/watchlists`).then((response) => response.json()).then(async (data: { items?: { id: string; name: string }[] }) => {
      if (!live) return;
      const list = data.items?.find((item) => item.name === "Market Explorer");
      if (!list) return;
      setWatchlistId(list.id);
      const detail = await fetch(`${apiRoot}/api/v1/watchlists/${encodeURIComponent(list.id)}/items`).then((response) => response.json()) as { items?: { pair_id: string }[] };
      if (live) setWatchlist((detail.items ?? []).map((item) => item.pair_id));
    }).catch(() => { if (live) setWatchlistMessage("Watchlists are unavailable; check the API connection."); });
    return () => { live = false; };
  }, []);
  const histories = useMemo(() => {
    const grouped = new Map(pairs.map((pair) => [pair.id, [] as BasisRow[]]));
    for (const row of rows) grouped.get(row.pair_id)?.push(row);
    for (const history of grouped.values()) history.sort((a, b) => Date.parse(a.minute) - Date.parse(b.minute));
    return grouped;
  }, [pairs, rows]);
  const metrics = useMemo(() => new Map(pairs.map((pair) => {
    const history = histories.get(pair.id) ?? [];
    const basis = history.map((row) => row.basis_bps);
    const volumes = history.reduce((acc, row) => [acc[0] + row.spot_volume, acc[1] + row.perp_volume], [0, 0]);
    const mean = basis.length ? basis.reduce((sum, value) => sum + value, 0) / basis.length : null;
    const variance = mean == null ? null : basis.reduce((sum, value) => sum + (value - mean) ** 2, 0) / basis.length;
    const max = basis.length ? basis.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0) : null;
    return [pair.id, { history, latest: history.at(-1), mean, max, volatility: variance == null ? null : Math.sqrt(variance), spotVolume: volumes[0], perpVolume: volumes[1], ratio: volumes[0] > 0 ? volumes[1] / volumes[0] : null, coverage: history.length }];
  })), [pairs, histories]);
  const listed = pairs.filter((pair) => `${pair.asset} ${pair.spot} ${pair.perp} ${pair.venue} ${pair.quote}`.toLowerCase().includes(query.toLowerCase()) && (!watchOnly || watchlist.includes(pair.id)));
  const sorted = [...listed].sort((a, b) => {
    const metricFor = (pair: PairRow): string | number => {
      const stat = metrics.get(pair.id)!;
      const record: Record<MarketSort, string | number> = { asset: pair.asset, basis: stat.latest?.basis_bps ?? -Infinity, mean: stat.mean ?? -Infinity, max: stat.max ?? -Infinity, volatility: stat.volatility ?? -Infinity, spotVolume: stat.spotVolume, perpVolume: stat.perpVolume, ratio: stat.ratio ?? -Infinity, coverage: stat.coverage };
      return record[sort];
    };
    const left = metricFor(a), right = metricFor(b);
    const leftMissing = left === -Infinity;
    const rightMissing = right === -Infinity;
    if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
    if (leftMissing && rightMissing) return 0;
    const result = typeof left === "string" ? left.localeCompare(String(right)) : Number(left) - Number(right);
    return descending ? -result : result;
  });
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const visible = sorted.slice(Math.min(page, pages - 1) * pageSize, (Math.min(page, pages - 1) + 1) * pageSize);
  const toggleColumn = (id: string) => setColumns((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleWatch = async (id: string) => {
    try {
      let listId = watchlistId;
      if (!listId) {
        const response = await fetch(`${apiRoot}/api/v1/watchlists`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Market Explorer" }) });
        if (!response.ok) throw new Error("Could not create a watchlist");
        const list = await response.json() as { id: string };
        listId = list.id;
        setWatchlistId(listId);
      }
      const exists = watchlist.includes(id);
      const response = await fetch(`${apiRoot}/api/v1/watchlists/${encodeURIComponent(listId)}/items${exists ? `/${encodeURIComponent(id)}` : ""}`, exists ? { method: "DELETE" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pair_id: id }) });
      if (!response.ok) throw new Error("Could not update the saved watchlist");
      setWatchlist((current) => exists ? current.filter((item) => item !== id) : [...current, id]);
      setWatchlistMessage(exists ? "Pair removed from saved watchlist." : "Pair added to saved watchlist.");
    } catch (error) { setWatchlistMessage(error instanceof Error ? error.message : "Could not update the saved watchlist."); }
  };
  const treeData = sorted.flatMap((pair) => {
    const stat = metrics.get(pair.id)!;
    if (stat.latest == null) return [];
    const size = metric === "absoluteBasis" ? Math.abs(stat.latest.basis_bps) : metric === "observations" ? stat.coverage : stat.volatility ?? 0;
    return [{ name: pair.asset, value: Math.max(size, 1e-9), basis: stat.latest.basis_bps, id: pair.id, itemStyle: { color: stat.latest.basis_bps >= 0 ? colors.positive : colors.negative } }];
  });
  const treemapOption = { tooltip: { ...tooltip, formatter: (item: { data: { name: string; basis: number; value: number } }) => `${item.data.name}<br/>Basis: ${item.data.basis.toFixed(2)} bps<br/>Tile metric: ${item.data.value.toLocaleString()}` }, series: [{ type: "treemap", roam: false, leafDepth: 1, breadcrumb: { show: false }, label: { show: true, color: "#07111b", formatter: "{b}" }, data: treeData }] };
  const sortBy = (key: MarketSort) => { if (sort === key) setDescending((value) => !value); else { setSort(key); setDescending(false); } setPage(0); };
  const format = (value: number | null | undefined, digits = 2) => value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
  return <div className="researchWorkspace">
    <div className="researchToolbar"><label className="tableSearch explorerSearch"><input value={query} onChange={(event) => { onQueryChange(event.target.value); setPage(0); }} placeholder="Search markets" aria-label="Search markets" /></label><label className="researchControl">Tile size<select value={metric} onChange={(event) => setMetric(event.target.value as MarketMetric)}><option value="absoluteBasis">Absolute latest basis</option><option value="observations">Observation count</option><option value="volatility">Observed basis volatility</option></select></label><label className="researchControl">Rows per page<select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(0); }}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select></label><details className="columnChooser"><summary>Columns ({columns.length})</summary><div>{marketColumns.map(([id, label]) => <label key={id}><input type="checkbox" checked={columns.includes(id)} disabled={columns.length === 1 && columns.includes(id)} onChange={() => toggleColumn(id)} />{label}</label>)}</div></details><button className={`opsButton${watchOnly ? " primary" : ""}`} onClick={() => { setWatchOnly((value) => !value); setPage(0); }}>★ Watchlist ({watchlist.length})</button><span className="researchCount">{sorted.length.toLocaleString()} eligible markets · observed rows only</span></div>{watchlistMessage && <p className="researchAnnotation" role="status">{watchlistMessage}</p>}
    <Panel title="Market matrix" subtitle="Tile size follows the selected observed metric; color shows signed latest basis. Candle volumes use each underlying token unit and should be compared within a pair. Markets without observations are left out."><ReactECharts option={treemapOption} style={{ height: 310 }} notMerge lazyUpdate onEvents={{ click: (event: { data?: { id?: string } }) => { if (event.data?.id) onOpenPair(event.data.id); } }} /><div className="chartFoot"><span>Premium</span><span style={{ color: colors.positive }}>■</span><span>Discount</span><span style={{ color: colors.negative }}>■</span><span className="footRight">Select a tile to open its Basis Terminal</span></div></Panel>
    <Panel title="Comparable markets" subtitle="Candle volume columns use each market's underlying token unit. Sortable observed values; missing observations remain blank rather than being treated as zero."><div className="tableScroll researchTableWrap" tabIndex={0}><table className="researchTable"><thead><tr>{marketColumns.filter(([id]) => columns.includes(id)).map(([id, label]) => <th key={id}>{(["asset", "basis", "mean", "max", "volatility", "spotVolume", "perpVolume", "ratio", "coverage"] as string[]).includes(id) ? <button className="sortButton" onClick={() => sortBy(id as MarketSort)}>{label}{sort === id ? descending ? " ↓" : " ↑" : ""}</button> : label}</th>)}</tr></thead><tbody>{visible.map((pair) => { const stat = metrics.get(pair.id)!; const history = stat.history; const current = stat.latest?.basis_bps; const cells: Record<string, React.ReactNode> = { asset: <b>{pair.asset}</b>, spot: pair.spot, perp: pair.perp, venue: pair.venue, quote: pair.quote, spotPrice: format(stat.latest?.spot, pair.spot_price != null && pair.spot_price < 1 ? 5 : 2), perpPrice: format(stat.latest?.perp, pair.perp_price != null && pair.perp_price < 1 ? 5 : 2), basisPercent: current == null ? "—" : `${format(current / 100)}%`, basis: current == null ? "—" : <span className={current >= 0 ? "positive" : "negative"}>{format(current)} bps</span>, mean: format(stat.mean), max: format(stat.max), volatility: format(stat.volatility), spotVolume: format(stat.spotVolume, 2), perpVolume: format(stat.perpVolume, 2), ratio: format(stat.ratio), coverage: stat.coverage.toLocaleString(), sparkline: <Sparkline values={history.slice(-60).map((row) => row.basis_bps)} />, watchlist: <button className="watchToggle" aria-label={`${watchlist.includes(pair.id) ? "Remove from" : "Add to"} watchlist ${pair.asset}`} aria-pressed={watchlist.includes(pair.id)} onClick={(event) => { event.stopPropagation(); void toggleWatch(pair.id); }}>{watchlist.includes(pair.id) ? "★" : "☆"}</button> };
      return <tr key={pair.id} onClick={() => onOpenPair(pair.id)} tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter") onOpenPair(pair.id); }}>{marketColumns.filter(([id]) => columns.includes(id)).map(([id]) => <td key={id}>{cells[id]}</td>)}</tr>;
    })}{visible.length === 0 && <tr><td colSpan={columns.length} className="emptyRow">No markets match the current search and watchlist filters.</td></tr>}</tbody></table></div><div className="researchPager"><span>Showing {sorted.length ? page * pageSize + 1 : 0}–{Math.min((page + 1) * pageSize, sorted.length)} of {sorted.length}</span><button className="opsButton" disabled={page <= 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>Previous</button><span>Page {Math.min(page + 1, pages)} of {pages}</span><button className="opsButton" disabled={page + 1 >= pages} onClick={() => setPage((value) => Math.min(pages - 1, value + 1))}>Next</button></div></Panel>
  </div>;
}

function heatmapOption(rows: FillRow[], mode: "base" | "quote", light: boolean, dayOfWeek: boolean) {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const date = new Date(row.minute);
    const hour = date.getUTCHours();
    const day = dayOfWeek ? date.getUTCDay() : Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000);
    const key = `${day}:${hour}`;
    const value = mode === "base" ? row.spot_base_quantity + row.perp_base_quantity : row.spot_quote_notional_usdc + row.perp_quote_notional_usdc;
    totals.set(key, (totals.get(key) ?? 0) + value);
  }
  const dayKeys = [...new Set([...totals.keys()].map((key) => Number(key.split(":")[0])))].sort((a, b) => a - b);
  const labels = dayOfWeek ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] : dayKeys.map((day) => new Date(day * 86_400_000).toISOString().slice(0, 10));
  const points = [...totals].map(([key, value]) => { const [day, hour] = key.split(":").map(Number); return [hour, dayOfWeek ? day : dayKeys.indexOf(day), value]; });
  const max = Math.max(0, ...points.map((point) => point[2]));
  return { tooltip: { ...tooltip, formatter: (point: { value: number[] }) => `${labels[point.value[1]]} · ${String(point.value[0]).padStart(2, "0")}:00 UTC<br/>Observed volume: ${point.value[2].toLocaleString()}` }, grid: { left: 78, right: 16, top: 12, bottom: 36 }, xAxis: { type: "category", data: Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`), ...axis(light) }, yAxis: { type: "category", data: labels, ...axis(light) }, visualMap: { min: 0, max: max || 1, calculable: true, orient: "horizontal", left: "center", bottom: 0, textStyle: { color: light ? "#526276" : "#a0adbe" }, inRange: { color: ["#172433", "#2563a6", "#2dd4bf"] } }, series: [{ type: "heatmap", data: points, progressive: 1000, emphasis: { itemStyle: { shadowBlur: 8, shadowColor: "rgba(0,0,0,.4)" } } }] };
}

export function VolumeWorkspace({ rows, light, available, reason, total, returnedCount }: { rows: FillRow[]; light: boolean; available: boolean | null; reason?: string; total: number | null; returnedCount: number }) {
  const [mode, setMode] = useState<"base" | "quote">("base");
  const [inspection, setInspection] = useState<FillRow | null>(null);
  const sorted = [...rows].sort((a, b) => Date.parse(a.minute) - Date.parse(b.minute));
  const unit = mode === "base" ? "base units" : "USDC notional";
  const values = (row: FillRow) => mode === "base" ? [row.spot_base_quantity, row.perp_base_quantity] : [row.spot_quote_notional_usdc, row.perp_quote_notional_usdc];
  const shares = sorted.map((row) => { const [spot, perp] = values(row); const sum = spot + perp; return [row.minute, sum ? spot / sum : null, sum ? perp / sum : null]; });
  const ratioValues = rows.map((row) => row.volume_ratio_perp_to_spot).filter((value): value is number => value != null && Number.isFinite(value));
  const ratioBins = Array.from({ length: 20 }, (_, index) => { const maximum = ratioValues.length ? Math.max(...ratioValues) : 1; return { min: maximum * index / 20, max: maximum * (index + 1) / 20, count: 0 }; });
  ratioValues.forEach((value) => { const index = Math.min(19, Math.floor(value / (ratioBins[19].max || 1) * 20)); ratioBins[index].count++; });
  const ratioOption = { tooltip, xAxis: { type: "category", data: ratioBins.map((bin) => `${bin.min.toFixed(2)}–${bin.max.toFixed(2)}`), axisLabel: { ...axis(light).axisLabel, rotate: 45 } }, yAxis: { type: "value", name: "Minutes", ...axis(light) }, series: [{ type: "bar", data: ratioBins.map((bin) => bin.count), itemStyle: { color: colors.neutral } }] };
  const scatterRows = rows.filter((row) => row.vwap_basis_bps != null && Number.isFinite(row.vwap_basis_bps));
  const scatterOption = { tooltip: { ...tooltip, formatter: (item: { data: number[] }) => `Basis: ${item.data[0].toFixed(2)} bps<br/>Volume: ${item.data[1].toLocaleString()} ${unit}<br/>Minute index: ${item.data[2]}` }, brush: { toolbox: ["rect", "polygon", "clear"], xAxisIndex: 0 }, xAxis: { type: "value", name: "VWAP basis (bps)", ...axis(light) }, yAxis: { type: "value", name: unit, ...axis(light) }, dataZoom: [{ type: "inside" }, { type: "slider" }], series: [{ type: "scatter", symbolSize: 8, itemStyle: { color: colors.neutral, opacity: 0.65 }, data: scatterRows.map((row, index) => [row.vwap_basis_bps, values(row)[0] + values(row)[1], index]) }] };
  const quantileOption = { tooltip: { ...tooltip, trigger: "axis" }, legend: { textStyle: { color: light ? "#526276" : "#a0adbe" } }, xAxis: { type: "time", ...axis(light) }, yAxis: { type: "value", name: "Execution size (base units)", ...axis(light) }, dataZoom: [{ type: "inside" }, { type: "slider" }], series: (["spot", "perp"] as const).flatMap((side) => ([50, 90, 99] as const).map((quantile) => ({ name: `${side === "spot" ? "Spot" : "Perpetual"} P${quantile}`, type: "line", showSymbol: false, lineStyle: { width: quantile === 50 ? 2 : 1, type: quantile === 99 ? "dashed" : "solid" }, itemStyle: { color: side === "spot" ? colors.spot : colors.perp }, data: sorted.flatMap((row) => { const value = row[`${side}_p${quantile}_execution_size`]; return value == null ? [] : [[row.minute, value]]; }) }))) };
  const onClick = { click: (event: { data?: number[] }) => { const index = event.data?.[2]; if (typeof index === "number") setInspection(scatterRows[index] ?? null); } };
  if (available === null) return <div className="emptyState"><h2>Loading crossed-fill aggregates</h2><p>Reading this instrument’s completed-minute fill series from the local API.</p></div>;
  if (!available) return <div className="emptyState"><h2>Fill data unavailable</h2><p>{reason ?? "No matched crossed-fill aggregates are available for this instrument."}</p><div className="emptyCommand"><code>make ingest-starter</code><span>Seven spot and native-perpetual fill partitions</span></div></div>;
  return <div className="researchWorkspace"><div className="researchToolbar"><label className="researchControl">Aggregate volume units<select value={mode} onChange={(event) => setMode(event.target.value as "base" | "quote")}><option value="base">Normalized base quantity</option><option value="quote">Raw USDC notional</option></select></label><span className="researchCount">{rows.length.toLocaleString()} observed fill minutes · no missing minutes imputed · execution-size quantiles remain in base units</span></div>
    {total != null && total > returnedCount && <p className="researchAnnotation" role="status">The API returned the latest {returnedCount.toLocaleString()} of {total.toLocaleString()} fill minutes; the current date and as-of filters show {rows.length.toLocaleString()} of those.</p>}
    <Panel title="Relative activity share" subtitle={`Spot and perpetual shares of each observed minute's ${unit}; stacked to 100%.`}><ReactECharts option={{ tooltip: { ...tooltip, trigger: "axis", valueFormatter: (value: number) => `${(value * 100).toFixed(1)}%` }, legend: { textStyle: { color: light ? "#526276" : "#a0adbe" } }, xAxis: { type: "time", ...axis(light) }, yAxis: { type: "value", min: 0, max: 1, axisLabel: { formatter: (value: number) => `${value * 100}%`, ...axis(light).axisLabel } }, dataZoom: [{ type: "inside" }, { type: "slider" }], series: [{ name: "Spot share", type: "line", stack: "share", areaStyle: { opacity: 0.72 }, showSymbol: false, itemStyle: { color: colors.spot }, data: shares.map((point) => [point[0], point[1]]) }, { name: "Perpetual share", type: "line", stack: "share", areaStyle: { opacity: 0.72 }, showSymbol: false, itemStyle: { color: colors.perp }, data: shares.map((point) => [point[0], point[2]]) }] }} style={{ height: 300 }} notMerge lazyUpdate /></Panel>
    <div className="researchGrid two"><Panel title="Perpetual to spot volume ratio" subtitle="Distribution of observed minutes with positive spot volume; zero-volume denominators are excluded."><ReactECharts option={ratioOption} style={{ height: 290 }} notMerge lazyUpdate /></Panel><Panel title="Basis versus relative volume" subtitle="Each point is an observed minute with enough fills on both sides to estimate VWAP basis. Brush to select points."><ReactECharts option={scatterOption} style={{ height: 290 }} notMerge lazyUpdate onEvents={onClick} />{inspection && <p className="researchAnnotation" role="status">Selected {inspection.minute}: {inspection.vwap_basis_bps?.toFixed(2)} bps, {values(inspection).reduce((a, b) => a + b, 0).toLocaleString()} {unit}.</p>}</Panel></div>
    <div className="researchGrid two"><Panel title="UTC hour activity" subtitle={`Combined observed spot and perpetual ${unit} by UTC date and hour.`}><ReactECharts option={heatmapOption(rows, mode, light, false)} style={{ height: 320 }} notMerge lazyUpdate /></Panel><Panel title="Day-of-week activity" subtitle={`Combined observed ${unit} by UTC weekday and hour; incomplete coverage is retained as missing.`}><ReactECharts option={heatmapOption(rows, mode, light, true)} style={{ height: 320 }} notMerge lazyUpdate /></Panel></div>
    <Panel title="Execution-size quantiles" subtitle="Per-minute fill P50, P90, and P99 reported by the source aggregates; gaps represent minutes without fills."><ReactECharts option={quantileOption} style={{ height: 320 }} notMerge lazyUpdate /><div className="chartFoot">Quantiles summarize each minute's execution-size distribution; they do not reconstruct individual trades.</div></Panel>
  </div>;
}

type LabEvent = { duration_minutes: number; right_censored: boolean; classification: string; pair_id: string };
export function StatisticalLabWorkspace({ rows, pairs, events, eventsAvailable, eventReason, light, selected }: { rows: BasisRow[]; pairs: PairRow[]; events: LabEvent[]; eventsAvailable: boolean | null; eventReason?: string; light: boolean; selected: string }) {
  const [comparisonIds, setComparisonIds] = useState<string[]>(selected ? [selected] : []);
  useEffect(() => { if (selected) { setComparisonIds([selected]); return; } setComparisonIds((current) => current.length || !rows.length ? current : [rows.at(-1)!.pair_id]); }, [selected, rows]);
  const defaultId = selected || rows.at(-1)?.pair_id || "";
  const selectedIds = comparisonIds.length ? comparisonIds : defaultId ? [defaultId] : [];
  const primaryId = selectedIds[0] ?? defaultId;
  const ordered = rows.filter((row) => row.pair_id === primaryId).sort((a, b) => Date.parse(a.minute) - Date.parse(b.minute));
  const basis = ordered.map((row) => row.basis_bps);
  const absolute = basis.map(Math.abs);
  const finite = basis.filter(Number.isFinite);
  const q = (p: number) => sampleQuantile(finite, p);
  const histMin = finite.length ? finite.reduce((minimum, value) => Math.min(minimum, value), Number.POSITIVE_INFINITY) : 0;
  const histMax = finite.length ? finite.reduce((maximum, value) => Math.max(maximum, value), Number.NEGATIVE_INFINITY) : 0;
  const histWidth = histMax > histMin ? (histMax - histMin) / 32 : 1;
  const histogram = Array.from({ length: 32 }, (_, index) => ({ center: histMin + histWidth * (index + .5), count: 0 }));
  finite.forEach((value) => { const index = Math.min(31, Math.max(0, Math.floor((value - histMin) / histWidth))); histogram[index].count++; });
  const ecdfSeries = selectedIds.map((id) => ({ id, asset: pairs.find((pair) => pair.id === id)?.asset ?? id, values: empiricalCdf(rows.filter((row) => row.pair_id === id).map((row) => row.basis_bps)) }));
  const boxSeries = selectedIds.map((id) => { const values = rows.filter((row) => row.pair_id === id).map((row) => row.basis_bps); const minimum = values.reduce((value, current) => Math.min(value, current), Number.POSITIVE_INFINITY); const maximum = values.reduce((value, current) => Math.max(value, current), Number.NEGATIVE_INFINITY); return { id, asset: pairs.find((pair) => pair.id === id)?.asset ?? id, values: values.length ? [minimum, sampleQuantile(values, .25), sampleQuantile(values, .5), sampleQuantile(values, .75), maximum] : [] }; }).filter((item) => item.values.length);
  const acfBasis = autocorrelation(basis, 30), acfAbsolute = autocorrelation(absolute, 30);
  const state = (value: number) => value > 10 ? 0 : value < -10 ? 2 : 1;
  const transitions = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (const pair of contiguousPairs(ordered, (row) => row.basis_bps)) transitions[state(pair.previous)][state(pair.current)]++;
  const transitionPoints = transitions.flatMap((values, from) => values.map((count, to) => [to, from, count]));
  const reversion = estimateMeanReversion(ordered);
  const orderedByTime = [...ordered].sort((a, b) => Date.parse(a.minute) - Date.parse(b.minute));
  const returnPairs = orderedByTime.slice(1).flatMap((row, index) => {
    const prev = orderedByTime[index];
    if (Date.parse(row.minute) - Date.parse(prev.minute) !== 60_000 || prev.spot <= 0 || prev.perp <= 0) return [];
    return [{ minute: row.minute, spot: row.spot / prev.spot - 1, perp: row.perp / prev.perp - 1 }];
  });
  const rollingCorrelation = returnPairs.flatMap((_, index) => {
    const window = returnPairs.slice(Math.max(0, index - 29), index + 1);
    if (window.length < 10) return [];
    const meanX = window.reduce((sum, point) => sum + point.spot, 0) / window.length;
    const meanY = window.reduce((sum, point) => sum + point.perp, 0) / window.length;
    const cov = window.reduce((sum, point) => sum + (point.spot - meanX) * (point.perp - meanY), 0);
    const varX = window.reduce((sum, point) => sum + (point.spot - meanX) ** 2, 0);
    const varY = window.reduce((sum, point) => sum + (point.perp - meanY) ** 2, 0);
    return varX && varY ? [[window.at(-1)!.minute, cov / Math.sqrt(varX * varY)]] : [];
  });
  const selectedEvents = events.filter((event) => event.pair_id === primaryId);
  const survival = kaplanMeier(selectedEvents.map((event) => ({ minutes: event.duration_minutes, censored: event.right_censored })));
  const hourTotals = Array.from({ length: 24 }, () => [] as number[]);
  const dayTotals = Array.from({ length: 7 }, () => [] as number[]);
  for (const row of ordered) { const date = new Date(row.minute); hourTotals[date.getUTCHours()].push(row.basis_bps); dayTotals[date.getUTCDay()].push(row.basis_bps); }
  const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const seasonality = (labels: string[], values: number[][]) => ({ tooltip, xAxis: { type: "category", data: labels, axisLabel: { ...axis(light).axisLabel, rotate: labels.length > 10 ? 35 : 0 } }, yAxis: { type: "value", name: "Mean basis (bps)", ...axis(light) }, series: [{ type: "bar", data: values.map((items) => mean(items) == null ? "-" : { value: mean(items), itemStyle: { color: mean(items)! >= 0 ? colors.positive : colors.negative } }), markLine: { symbol: "none", data: [{ yAxis: 0 }], lineStyle: { type: "dashed", color: "#8391a5" } } }] });
  const boxOption = { tooltip: { ...tooltip, trigger: "item" }, legend: { data: boxSeries.map((item) => item.asset), textStyle: { color: light ? "#526276" : "#a0adbe" } }, xAxis: { type: "category", data: boxSeries.map((item) => item.asset), ...axis(light) }, yAxis: { type: "value", name: "Basis (bps)", ...axis(light) }, series: [{ type: "boxplot", data: boxSeries.map((item) => item.values) }] };
  const ecdfOption = { tooltip: { ...tooltip, trigger: "axis", formatter: (items: { seriesName: string; value: number[] }[]) => items.map((item) => `${item.seriesName}: ${item.value[0].toFixed(2)} bps<br/>Cumulative share ${(item.value[1] * 100).toFixed(1)}%`).join("<br/>") }, legend: { data: ecdfSeries.map((item) => item.asset), textStyle: { color: light ? "#526276" : "#a0adbe" } }, xAxis: { type: "value", name: "Basis (bps)", ...axis(light) }, yAxis: { type: "value", min: 0, max: 1, axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%`, ...axis(light).axisLabel } }, dataZoom: [{ type: "inside" }, { type: "slider" }], series: ecdfSeries.map((item, index) => ({ name: item.asset, type: "line", showSymbol: false, step: "end", data: item.values, lineStyle: { color: [colors.spot, colors.perp, colors.neutral, colors.positive, colors.negative][index % 5] } })) };
  const histogramOption = { tooltip: { ...tooltip, formatter: (item: { dataIndex: number }) => `${histogram[item.dataIndex].center.toFixed(2)} bps<br/>${histogram[item.dataIndex].count.toLocaleString()} observations` }, xAxis: { type: "category", name: "Basis (bps)", data: histogram.map((bin) => bin.center.toFixed(0)), axisLabel: { ...axis(light).axisLabel, interval: 3 } }, yAxis: { type: "value", name: "Observed count", ...axis(light) }, series: [{ type: "bar", barMaxWidth: 24, data: histogram.map((bin) => ({ value: bin.count, itemStyle: { color: bin.center >= 0 ? colors.positive : colors.negative } })) }] };
  const acfOption = { tooltip, legend: { data: ["Basis", "Absolute basis"], textStyle: { color: light ? "#526276" : "#a0adbe" } }, xAxis: { type: "category", name: "Lag (observations)", data: acfBasis.map((point) => point[0]), ...axis(light) }, yAxis: { type: "value", min: -1, max: 1, ...axis(light) }, series: [{ type: "bar", name: "Basis", data: acfBasis.map((point) => point[1]), itemStyle: { color: colors.spot } }, { type: "bar", name: "Absolute basis", data: acfAbsolute.map((point) => point[1]), itemStyle: { color: colors.perp } }] };
  const transitionOption = { tooltip: { ...tooltip, formatter: (item: { value: number[] }) => `${["Premium", "Near parity", "Discount"][item.value[1]]} → ${["Premium", "Near parity", "Discount"][item.value[0]]}<br/>Transitions: ${item.value[2]}` }, xAxis: { type: "category", data: ["Premium", "Near parity", "Discount"], ...axis(light) }, yAxis: { type: "category", data: ["Discount", "Near parity", "Premium"], ...axis(light) }, visualMap: { min: 0, max: Math.max(1, ...transitionPoints.map((point) => point[2])), calculable: true, orient: "horizontal", left: "center", bottom: 0, textStyle: { color: light ? "#526276" : "#a0adbe" }, inRange: { color: ["#172433", "#2563a6", "#2dd4bf"] } }, series: [{ type: "heatmap", data: transitionPoints.map(([x, y, count]) => [x, 2 - y, count]) }] };
  const correlationOption = { tooltip: { ...tooltip, trigger: "axis", valueFormatter: (value: number) => value.toFixed(3) }, xAxis: { type: "time", ...axis(light) }, yAxis: { type: "value", min: -1, max: 1, name: "Return correlation", ...axis(light) }, dataZoom: [{ type: "inside" }, { type: "slider" }], series: [{ type: "line", showSymbol: false, data: rollingCorrelation, lineStyle: { color: colors.neutral } }] };
  const survivalOption = { tooltip: { ...tooltip, formatter: (item: { value: number[] }) => `${item.value[0]} minutes<br/>Survival: ${(item.value[1] * 100).toFixed(1)}%` }, xAxis: { type: "value", name: "Event duration (minutes)", ...axis(light) }, yAxis: { type: "value", min: 0, max: 1, axisLabel: { formatter: (value: number) => `${(value * 100).toFixed(0)}%`, ...axis(light).axisLabel } }, series: [{ type: "line", step: "end", showSymbol: true, data: survival.map((point) => [point.minutes, point.survival]), lineStyle: { color: colors.negative } }] };
  const noRows = !ordered.length;
  return <div className="researchWorkspace">
    <div className="researchToolbar"><details className="columnChooser"><summary>Compare pairs ({selectedIds.length})</summary><div>{pairs.filter((pair) => rows.some((row) => row.pair_id === pair.id)).map((pair) => <label key={pair.id}><input type="checkbox" checked={selectedIds.includes(pair.id)} onChange={() => setComparisonIds((current) => current.includes(pair.id) ? current.filter((id) => id !== pair.id) : [...current, pair.id])} />{pair.asset} · {pair.venue}</label>)}</div></details><span className="researchCount">Primary series: {pairs.find((pair) => pair.id === primaryId)?.asset ?? primaryId} · {ordered.length.toLocaleString()} observed closes</span><span className="researchCount">No missing intervals are filled or interpolated.</span></div>
    {noRows ? <div className="emptyState"><h2>No observations for this selection</h2><p>Adjust pair, date, or venue filters to inspect an observed basis series.</p></div> : <>
      <Panel title="Observed basis histogram" subtitle="32 equal-width bins over the primary market's observed signed basis values; missing intervals are not imputed."><ReactECharts option={histogramOption} style={{ height: 300 }} notMerge lazyUpdate /></Panel>
      <div className="researchGrid two"><Panel title="Empirical cumulative distribution" subtitle="Compare empirical shares across selected markets; each curve uses its observed signed basis values."><ReactECharts option={ecdfOption} style={{ height: 310 }} notMerge lazyUpdate /></Panel><Panel title="Observed basis boxplots" subtitle="Compare medians and quartiles for selected markets; no normality assumption is made."><ReactECharts option={boxOption} style={{ height: 310 }} notMerge lazyUpdate /></Panel></div>
      <Panel title="Quantile analysis" subtitle="Nearest-rank empirical quantiles for the primary observed basis series."><div className="quantileStrip">{[.1, .25, .5, .75, .9, .95, .99].map((probability) => <div key={probability}><span>P{Math.round(probability * 100)}</span><b>{q(probability)?.toFixed(2) ?? "—"} bps</b></div>)}</div></Panel>
      <div className="researchGrid two"><Panel title="Basis autocorrelation" subtitle="Lag correlation over the observed sequence. Gaps are not treated as zero returns."><ReactECharts option={acfOption} style={{ height: 310 }} notMerge lazyUpdate /></Panel><Panel title="Basis regime transitions" subtitle="One-minute contiguous transitions between premium (>10 bps), near parity (±10 bps), and discount (<−10 bps)."><ReactECharts option={transitionOption} style={{ height: 310 }} notMerge lazyUpdate /></Panel></div>
      <Panel title="Mean-reversion diagnostics" subtitle="Descriptive AR(1) regression of one-minute basis change on prior basis; estimates do not establish stationarity or predict future values."><div className="diagnosticGrid"><div><span>Eligible contiguous pairs</span><b>{reversion.observations.toLocaleString()}</b></div><div><span>Estimated slope</span><b>{reversion.slope == null ? "Insufficient data" : reversion.slope.toFixed(5)}</b></div><div><span>Slope standard error</span><b>{reversion.standardError == null ? "—" : reversion.standardError.toFixed(5)}</b></div><div><span>Conditional half-life</span><b>{reversion.halfLifeMinutes == null ? "Not supported" : `${reversion.halfLifeMinutes.toFixed(1)} min`}</b></div></div><p className="researchCaveat">Half-life is shown only when the estimated AR(1) coefficient is between zero and one. This regression is descriptive and does not test stationarity, adjust for multiple comparisons, or imply a trading signal.</p></Panel>
      <div className="researchGrid two"><Panel title="Rolling spot/perpetual return correlation" subtitle="30-observation window over contiguous one-minute matched returns; at least 10 pairs are required."><ReactECharts option={correlationOption} style={{ height: 310 }} notMerge lazyUpdate /></Panel><Panel title="Divergence duration survival" subtitle={`Kaplan–Meier estimate from ${selectedEvents.length} historical threshold events; right-censored episodes remain censored.`}>{eventsAvailable === true && selectedEvents.length ? <ReactECharts option={survivalOption} style={{ height: 310 }} notMerge lazyUpdate /> : <div className="emptyState compact"><p>{eventsAvailable === null ? "Loading historical event durations…" : eventsAvailable === false ? eventReason ?? "Historical event durations are unavailable." : "No historical events meet the selected threshold and time filters."}</p></div>}<div className="chartFoot">Episodes at the data boundary are treated as right-censored.</div></Panel></div>
      <div className="researchGrid two"><Panel title="UTC hour seasonality" subtitle="Mean observed basis grouped by UTC hour; each bar reports its observation count in the tooltip."><ReactECharts option={{ ...seasonality(Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`), hourTotals), tooltip: { ...tooltip, formatter: (item: { dataIndex: number; value: number; name: string }) => `${item.name}<br/>Mean ${Number(item.value).toFixed(2)} bps<br/>n=${hourTotals[item.dataIndex].length}` } }} style={{ height: 290 }} notMerge lazyUpdate /></Panel><Panel title="UTC weekday seasonality" subtitle="Mean observed basis by weekday, without filling unobserved intervals."><ReactECharts option={{ ...seasonality(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], dayTotals), tooltip: { ...tooltip, formatter: (item: { dataIndex: number; value: number; name: string }) => `${item.name}<br/>Mean ${Number(item.value).toFixed(2)} bps<br/>n=${dayTotals[item.dataIndex].length}` } }} style={{ height: 290 }} notMerge lazyUpdate /></Panel></div>
    </>}
  </div>;
}
