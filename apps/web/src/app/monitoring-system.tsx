"use client";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Activity, Download, Play, Plus, RefreshCw, Save, Trash2 } from "lucide-react";

const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";
type Pair = { id: string; asset: string; spot: string; perp: string; venue: string; quote: string; observations: number };
type Rule = { id: string; name: string; pair_id: string; condition: string; threshold: number; lookback: number; min_history: number; min_duration_minutes: number; cooldown_minutes: number; hysteresis: number; enabled: boolean };
type Occurrence = { id: number; rule_id: string; pair_id: string; asset: string; condition: string; minute: string; score: number; basis_bps: number; run_id: string };
type Watchlist = { id: string; name: string; created_at: string; updated_at: string };
type WatchItem = { pair_id: string; created_at: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${api}${path}`, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (!response.ok) throw new Error((await response.text()) || `Request failed (${response.status})`);
  return (response.status === 204 ? null : await response.json()) as T;
}
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const patch = (body: unknown): RequestInit => ({ method: "PATCH", body: JSON.stringify(body) });
const conditionNames: Record<string, string> = {
  absolute_basis_threshold: "Basis threshold",
  rolling_z_score: "Rolling z score",
  rapid_expansion: "Rapid expansion",
  rapid_contraction: "Rapid contraction",
  reversal: "Basis reversal",
  sustained_divergence: "Sustained divergence",
  unusual_volume_divergence: "Unusual relative volume",
};
const prettyTime = (value: string) => value ? `${value.replace("T", " ").replace(/Z$/, " UTC")}` : "—";

export function MonitoringSystemPage({ page, pairs }: { page: string; pairs: Pair[] }) {
  if (page === "Alert Rules") return <AlertRules pairs={pairs} />;
  if (page === "Historical Alert Feed") return <AlertFeed />;
  if (page === "Watchlist") return <Watchlists pairs={pairs} />;
  if (page === "Data Coverage") return <DataCoverage />;
  if (page === "Data Sources") return <DataSources />;
  if (page === "Settings") return <Settings />;
  return null;
}

function AlertRules({ pairs }: { pairs: Pair[] }) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [name, setName] = useState("");
  const [pairID, setPairID] = useState("");
  const [condition, setCondition] = useState("absolute_basis_threshold");
  const [threshold, setThreshold] = useState("50");
  const [duration, setDuration] = useState("10");
  const [cooldown, setCooldown] = useState("60");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState("");
  const [editName, setEditName] = useState("");
  const [editThreshold, setEditThreshold] = useState("");
  const load = async () => { try { setRules((await request<{items:Rule[]}>("/api/v1/alerts")).items); } catch(e) { setMessage(String(e)); } };
  useEffect(() => { void load(); }, []);
  const create = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage("");
    try { await request("/api/v1/alerts", post({ name, pair_id: pairID, condition, threshold: Number(threshold), min_duration_minutes: Number(duration), cooldown_minutes: Number(cooldown) })); setName(""); await load(); setMessage("Rule created"); }
    catch(e) { setMessage(String(e)); } finally { setBusy(false); }
  };
  const update = async (rule: Rule, fields: Partial<Rule>) => { try { await request(`/api/v1/alerts/${encodeURIComponent(rule.id)}`, patch(fields)); await load(); setEditing(""); setMessage("Rule updated"); } catch(e) { setMessage(String(e)); } };
  const replay = async (rule: Rule) => { setBusy(true); try { const run = await request<{id:string;occurrence_count:number}>(`/api/v1/alerts/${encodeURIComponent(rule.id)}/replay`, {method:"POST"}); setMessage(`Replay complete: ${run.occurrence_count} occurrence${run.occurrence_count===1?"":"s"} · ${run.id}`); } catch(e) { setMessage(String(e)); } finally { setBusy(false); } };
  const remove = async (rule: Rule) => { if (!window.confirm(`Delete “${rule.name}” and its replay history?`)) return; try { await request(`/api/v1/alerts/${encodeURIComponent(rule.id)}`,{method:"DELETE"}); await load(); setMessage("Rule deleted"); } catch(e) { setMessage(String(e)); } };
  return <div className="opsPage">
    <Panel title="Create alert rule" detail="Rules replay against the loaded historical observations. No live notification is sent.">
      <form className="opsForm" onSubmit={create}>
        <label>Rule name<input required maxLength={120} value={name} onChange={e=>setName(e.target.value)} /></label>
        <label>Pair<select value={pairID} onChange={e=>setPairID(e.target.value)}><option value="">All observed pairs</option>{pairs.filter(p=>p.observations!==0).map(p=><option key={p.id} value={p.id}>{p.asset} · {p.spot} / {p.perp}</option>)}</select></label>
        <label>Condition<select value={condition} onChange={e=>setCondition(e.target.value)}>{Object.entries(conditionNames).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label>Threshold<input required type="number" min="0.01" step="any" value={threshold} onChange={e=>setThreshold(e.target.value)} /></label>
        <label>Minimum duration · minutes<input type="number" min="1" max="10080" value={duration} onChange={e=>setDuration(e.target.value)} /></label>
        <label>Cooldown · minutes<input type="number" min="0" max="525600" value={cooldown} onChange={e=>setCooldown(e.target.value)} /></label>
        <button className="opsButton primary" disabled={busy}><Plus size={14}/> Create rule</button>
      </form>
    </Panel>
    <Panel title="Saved rules" detail={`${rules.length} persisted rule${rules.length===1?"":"s"}`} action={<button className="opsButton" onClick={()=>void load()}><RefreshCw size={14}/> Refresh</button>}>
      {rules.length ? <div className="opsList">{rules.map(rule=><article className="opsRule" key={rule.id}>
        <div className="opsRuleMain">{editing===rule.id ? <div className="opsEdit"><input aria-label="Edit rule name" value={editName} onChange={e=>setEditName(e.target.value)}/><input aria-label="Edit threshold" type="number" step="any" value={editThreshold} onChange={e=>setEditThreshold(e.target.value)}/><button className="opsButton" onClick={()=>void update(rule,{name:editName,threshold:Number(editThreshold)})}><Save size={14}/> Save</button><button className="opsButton" onClick={()=>setEditing("")}>Cancel</button></div> : <><b>{rule.name}</b><span>{conditionNames[rule.condition] ?? rule.condition} · {rule.pair_id || "All pairs"} · threshold {rule.threshold}</span><small>Cooldown {rule.cooldown_minutes} min · duration {rule.min_duration_minutes} min · hysteresis {Math.round(rule.hysteresis*100)}%</small></>}</div>
        <div className="opsActions"><button className="opsButton" onClick={()=>void update(rule,{enabled:!rule.enabled})}>{rule.enabled?"Disable":"Enable"}</button><button className="opsButton" onClick={()=>{setEditing(rule.id);setEditName(rule.name);setEditThreshold(String(rule.threshold));}}>Edit</button><button className="opsButton" disabled={!rule.enabled||busy} onClick={()=>void replay(rule)}><Play size={13}/> Replay</button><button className="opsButton danger" onClick={()=>void remove(rule)}><Trash2 size={13}/> Delete</button></div>
      </article>)}</div> : <Empty text="No alert rules yet. Create one above to run it against the current archive."/>}
    </Panel>
    <Status message={message}/>
  </div>;
}

function AlertFeed() {
  const [items,setItems]=useState<Occurrence[]>([]);const [total,setTotal]=useState(0);const [offset,setOffset]=useState(0);const [pairID,setPairID]=useState("");const [ruleID,setRuleID]=useState("");const [message,setMessage]=useState("");const limit=100;
  const load=async()=>{try{const q=new URLSearchParams({limit:String(limit),offset:String(offset)});if(pairID)q.set("pair_id",pairID);if(ruleID)q.set("rule_id",ruleID);const d=await request<{items:Occurrence[];total:number}>(`/api/v1/alert-occurrences?${q}`);setItems(d.items);setTotal(d.total);setMessage("");}catch(e){setMessage(String(e));}};
  useEffect(()=>{void load();},[offset,pairID,ruleID]);
  return <div className="opsPage"><Panel title="Historical alert feed" detail={`${total.toLocaleString()} saved occurrences`} action={<a className="opsButton" href={`${api}/api/v1/exports/alert-occurrences`}><Download size={14}/> Export CSV</a>}>
    <div className="opsToolbar"><label>Pair ID<input value={pairID} onChange={e=>{setOffset(0);setPairID(e.target.value);}} placeholder="All pairs"/></label><label>Rule ID<input value={ruleID} onChange={e=>{setOffset(0);setRuleID(e.target.value);}} placeholder="All rules"/></label><button className="opsButton" onClick={()=>void load()}><RefreshCw size={14}/> Refresh</button></div>
    {items.length?<div className="opsTableWrap"><table className="opsTable"><thead><tr><th>UTC time</th><th>Asset / pair</th><th>Condition</th><th>Basis</th><th>Score</th><th>Rule</th><th>Replay</th></tr></thead><tbody>{items.map(item=><tr key={item.id}><td>{prettyTime(item.minute)}</td><td><b>{item.asset}</b><small>{item.pair_id}</small></td><td>{conditionNames[item.condition]??item.condition}</td><td>{item.basis_bps>0?"+":""}{item.basis_bps.toFixed(2)} bps</td><td>{item.score.toFixed(3)}</td><td><code>{item.rule_id}</code></td><td><code>{item.run_id}</code></td></tr>)}</tbody></table></div>:<Empty text="No saved alert occurrences match these filters."/>}
    <div className="opsPager"><span>Showing {total?offset+1:0}–{Math.min(offset+items.length,total)} of {total}</span><button className="opsButton" disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-limit))}>Previous</button><button className="opsButton" disabled={offset+limit>=total} onClick={()=>setOffset(offset+limit)}>Next</button></div>
  </Panel><Status message={message}/></div>;
}

function Watchlists({pairs}:{pairs:Pair[]}) {
  const [lists,setLists]=useState<Watchlist[]>([]);const [selected,setSelected]=useState("");const [items,setItems]=useState<WatchItem[]>([]);const [name,setName]=useState("");const [pairID,setPairID]=useState("");const [message,setMessage]=useState("");
  const load=async()=>{try{const data=await request<{items:Watchlist[]}>("/api/v1/watchlists");setLists(data.items);if(!selected&&data.items.length)setSelected(data.items[0].id);}catch(e){setMessage(String(e));}};
  const loadItems=async(id:string)=>{if(!id){setItems([]);return;}try{setItems((await request<{items:WatchItem[]}>(`/api/v1/watchlists/${id}/items`)).items);}catch(e){setMessage(String(e));}};
  useEffect(()=>{void load();},[]);useEffect(()=>{void loadItems(selected);},[selected]);
  const create=async(e:React.FormEvent)=>{e.preventDefault();try{const created=await request<Watchlist>("/api/v1/watchlists",post({name}));setName("");await load();setSelected(created.id);setMessage("Watchlist created");}catch(error){setMessage(String(error));}};
  const add=async()=>{if(!selected||!pairID)return;try{await request(`/api/v1/watchlists/${selected}/items`,post({pair_id:pairID}));setPairID("");await loadItems(selected);setMessage("Pair added");}catch(error){setMessage(String(error));}};
  const remove=async(id:string)=>{try{await request(`/api/v1/watchlists/${selected}/items/${encodeURIComponent(id)}`,{method:"DELETE"});await loadItems(selected);}catch(error){setMessage(String(error));}};
  return <div className="opsPage"><Panel title="Watchlists" detail="Saved pair collections are stored in the local SQLite database.">
    <form className="opsForm opsCreateList" onSubmit={create}><label>New watchlist name<input value={name} maxLength={120} onChange={e=>setName(e.target.value)} required/></label><button className="opsButton primary"><Plus size={14}/> Create watchlist</button></form>
    {lists.length?<div className="opsToolbar"><label>Watchlist<select value={selected} onChange={e=>setSelected(e.target.value)}>{lists.map(list=><option key={list.id} value={list.id}>{list.name}</option>)}</select></label><label>Add pair<select value={pairID} onChange={e=>setPairID(e.target.value)}><option value="">Select observed pair</option>{pairs.filter(p=>p.observations>0).map(p=><option key={p.id} value={p.id}>{p.asset} · {p.spot} / {p.perp}</option>)}</select></label><button className="opsButton" onClick={()=>void add()} disabled={!pairID}><Plus size={14}/> Add pair</button></div>:<Empty text="Create a watchlist to save instrument pairs."/>}
    {items.length>0&&<div className="opsList">{items.map(item=>{const pair=pairs.find(p=>p.id===item.pair_id);return <div className="opsWatchItem" key={item.pair_id}><div><b>{pair?.asset??item.pair_id}</b><small>{pair?`${pair.spot} / ${pair.perp} · ${pair.venue}`:item.pair_id}</small></div><button className="opsButton danger" onClick={()=>void remove(item.pair_id)}><Trash2 size={13}/> Remove</button></div>;})}</div>}
  </Panel><Status message={message}/></div>;
}

function DataCoverage() {
  const [data,setData]=useState<any>(null);const [message,setMessage]=useState("");
  const load=async()=>{try{setData(await request<any>("/api/v1/coverage"));setMessage("");}catch(e){setMessage(String(e));}};
  useEffect(()=>{void load();},[]);
  const recon=data?.fill_to_candle_reconciliation as {comparable_legs?:number;missing_or_zero_candle_legs?:number;mean_absolute_relative_volume_error?:number|null}|undefined;
  return <div className="opsPage"><Panel title="Partition coverage" detail="Daily source partitions within the observed candle date range." action={<button className="opsButton" onClick={()=>void load()}><RefreshCw size={14}/> Refresh</button>}>
    {data?.partition_coverage?.length?<><div className="opsTableWrap"><table className="opsTable"><thead><tr><th>Dataset</th><th>Available / expected</th><th>Missing</th><th>Missing</th><th>Stale</th><th>Stale</th><th>Compressed</th></tr></thead><tbody>{data.partition_coverage.map((row:any)=><tr key={row.dataset}><td><b>{row.dataset}</b></td><td>{row.available_partitions} / {row.expected_partitions}</td><td>{row.missing_partitions}</td><td>{Number(row.missing_percent).toFixed(1)}%</td><td>{row.stale_partitions}</td><td>{Number(row.stale_percent).toFixed(1)}%</td><td>{(row.compressed_bytes/1_000_000).toFixed(1)} MB</td></tr>)}</tbody></table></div><div className="opsMetricGrid"><Metric title="Observed candle rows" value={Number(data.observations??0).toLocaleString()}/><Metric title="Observed pairs" value={String(data.pairs??0)}/><Metric title="Fill/candle comparable legs" value={Number(recon?.comparable_legs??0).toLocaleString()}/><Metric title="Missing or zero candle legs" value={Number(recon?.missing_or_zero_candle_legs??0).toLocaleString()}/><Metric title="Mean relative volume error" value={recon?.mean_absolute_relative_volume_error==null?"Unavailable":`${(100*recon.mean_absolute_relative_volume_error).toFixed(2)}%`}/></div></>:<Empty text="Partition coverage is unavailable until an ingestion manifest and observed dataset are present."/>}
    <p className="opsNote">Stale counts refer to manifest entries with a different dataset revision or incomplete processing status. A missing manifest is reported as missing coverage.</p>
  </Panel><Status message={message}/></div>;
}

function DataSources() {
  const [data,setData]=useState<any>(null);const [message,setMessage]=useState("");
  useEffect(()=>{void request<any>("/api/v1/sources").then(setData).catch(e=>setMessage(String(e)));},[]);
  const source=data?.sources?.[0];const manifest=(source?.manifest_entries??[]) as Array<any>;
  return <div className="opsPage"><Panel title="Source snapshot" detail="Revision and provenance recorded for the loaded historical datasets.">
    {source?<><div className="opsMetricGrid"><Metric title="Source" value={source.name}/><Metric title="Revision" value={source.revision}/><Metric title="License" value={source.license}/><Metric title="Snapshot start" value={source.snapshot_start||"Unknown"}/><Metric title="Snapshot end" value={source.snapshot_end||"Unknown"}/></div><div className="opsChips">{(source.loaded_datasets??[]).map((x:string)=><span className="opsChip loaded" key={x}>{x} · loaded</span>)}{(source.not_ingested_datasets??[]).map((x:string)=><span className="opsChip" key={x}>{x} · not ingested</span>)}</div>
      {manifest.length?<div className="opsTableWrap"><table className="opsTable"><thead><tr><th>Dataset</th><th>Partition date</th><th>Venue</th><th>Rows</th><th>Size</th><th>SHA-256</th><th>Status</th><th>Retrieved</th></tr></thead><tbody>{manifest.map((entry:any,index:number)=><tr key={`${entry.dataset}-${entry.partition_date}-${index}`}><td>{entry.dataset}</td><td>{entry.partition_date}</td><td>{entry.venue}</td><td>{Number(entry.row_count??entry.source_row_count??0).toLocaleString()}</td><td>{(Number(entry.bytes??0)/1_000_000).toFixed(2)} MB</td><td><code className="opsHash" title={entry.sha256}>{entry.sha256||"Unavailable"}</code></td><td>{entry.processing_status||entry.download_status||"Unknown"}</td><td>{prettyTime(entry.retrieved_at)}</td></tr>)}</tbody></table></div>:<Empty text="No ingestion manifest was found for this API instance."/>}
      <details className="opsDetails"><summary>Quality reports</summary><pre>{JSON.stringify(source.quality_reports??{},null,2)}</pre></details>
    </>:<Empty text="Source metadata is unavailable."/>}
  </Panel><Status message={message}/></div>;
}

function Settings() {
  const [values,setValues]=useState<Record<string,unknown>>({default_page:"Overview",date_range_days:7,quote_currency:"USDC",venue:"hyperliquid",basis_unit:"bps"});const [message,setMessage]=useState("");const [busy,setBusy]=useState(false);
  useEffect(()=>{void request<{preferences:Record<string,unknown>}>("/api/v1/settings").then(d=>setValues(v=>({...v,...d.preferences}))).catch(e=>setMessage(String(e)));},[]);
  const save=async(e:FormEvent)=>{e.preventDefault();setBusy(true);try{const preferences=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,k==="date_range_days"?Number(v):v]));await request("/api/v1/settings",patch(preferences));setMessage("Preferences saved");}catch(error){setMessage(String(error));}finally{setBusy(false);}};
  const field=(key:string,label:string,options?:string[])=><label key={key}>{label}{options?<select value={String(values[key]??"")} onChange={e=>setValues(v=>({...v,[key]:e.target.value}))}>{options.map(x=><option key={x}>{x}</option>)}</select>:<input type={key==="date_range_days"?"number":"text"} min={key==="date_range_days"?1:undefined} max={key==="date_range_days"?3650:undefined} value={String(values[key]??"")} onChange={e=>setValues(v=>({...v,[key]:e.target.value}))}/>}</label>;
  return <div className="opsPage"><Panel title="Research defaults" detail="Preferences are saved locally and restored from the API on this workspace."><form className="opsForm opsSettings" onSubmit={save}>{field("default_page","Default page",["Overview","Market Explorer","Basis Terminal","Divergence Events","Volume Intelligence","Statistical Lab"])}{field("date_range_days","Default date range · days")}{field("quote_currency","Quote currency",["USDC","USD"])}{field("venue","Perpetual venue",["hyperliquid"])}{field("basis_unit","Basis unit",["bps","%","absolute"])}<button className="opsButton primary" disabled={busy}><Save size={14}/> Save preferences</button></form></Panel><Status message={message}/></div>;
}

function Panel({title,detail,action,children}:{title:string;detail?:string;action?:ReactNode;children:ReactNode}) { return <section className="panel opsPanel"><header className="opsPanelHead"><div><h2>{title}</h2>{detail&&<p>{detail}</p>}</div>{action}</header>{children}</section>; }
function Empty({text}:{text:string}) { return <div className="opsEmpty"><Activity size={20}/><p>{text}</p></div>; }
function Status({message}:{message:string}) { return message?<div className="opsStatus" role="status">{message}</div>:null; }
function Metric({title,value}:{title:string;value:string}) { return <div className="opsMetric"><span>{title}</span><b title={value}>{value}</b></div>; }
