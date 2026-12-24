import useDeferredEffect from "../../hooks/useDeferredEffect";
import { useCallback, useState } from "react";
import HistoricalContextUsed from "../../components/common/HistoricalContextUsed";
import { API_BASE_URL, apiFetch } from "../../services/apiClient";
import { formatNumber, formatNumericValue } from "../../utils/numberFormat";

const TABS = ["Overview", "Reports", "Thesis", "Notes", "Timeline"];
const STATUSES = ["DRAFT", "ACTIVE", "MONITORING", "CLOSED", "ARCHIVED"];

async function request(path, options) {
  const response = await apiFetch(`${API_BASE_URL}${path}`, options); const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Research workspace request failed."); return payload;
}
function when(value) { if (!value) return "Unavailable"; const date = new Date(value); return Number.isNaN(date.getTime()) ? "Unavailable" : date.toLocaleString(); }

function ProjectRail({ projects, selectedId, onSelect, onCreate, busy, readOnly }) {
  const [title, setTitle] = useState("");
  return <aside className="research-project-rail"><header><span>Research Workspace</span><strong>Persistent dossiers</strong></header>{!readOnly && <form onSubmit={(event) => { event.preventDefault(); if (title.trim()) { onCreate(title.trim()); setTitle(""); } }}><label htmlFor="new-research-project">New Research Project</label><input id="new-research-project" onChange={(event) => setTitle(event.target.value)} placeholder="Semiconductor Cycle" value={title} /><button disabled={busy || !title.trim()} type="submit">Create Project</button></form>}{STATUSES.map((status) => { const items = projects.filter((item) => item.status === status); return items.length ? <section key={status}><h3>{status}</h3>{items.map((item) => <button aria-pressed={selectedId === item.id} key={item.id} onClick={() => onSelect(item.id)} type="button"><strong>{item.title}</strong><small>{item._count?.reports || 0} reports · {when(item.updatedAt)}</small></button>)}</section> : null; })}</aside>;
}

function LatestReport({ report }) {
  if (!report) return <div className="workspace-empty">No saved report yet. Generate the first evidence-backed report.</div>;
  const content = report.structuredContent || {};
  return <article className="workspace-latest-report"><header><div><span>{report.reportType.replaceAll("_", " ")} · VERSION {report.versionNumber}</span><h3>{report.title}</h3></div><b>{formatNumber(report.confidence)}/100</b></header><p>{report.executiveSummary}</p>{report.evidenceSnapshot?.length > 0 && <div className="workspace-evidence-strip">{report.evidenceSnapshot.slice(0, 6).map((item) => <article key={`${item.sourceType}-${item.sourceId}-${item.metricName}`}><span>{item.sourceType}</span><strong>{item.symbol || item.sector || item.theme || item.metricName}</strong><small>{item.metricName}: {formatNumericValue(item.metricValue)}</small></article>)}</div>}<HistoricalContextUsed context={content.historicalContextUsed} />{content.limitations?.length > 0 && <footer>Limitations: {content.limitations.join(" · ")}</footer>}</article>;
}

function ProjectOverview({ project }) {
  const thesis = project.theses?.[0]; const report = project.reports?.[0];
  return <><div className="workspace-metric-row"><article><span>Status</span><strong>{project.status}</strong></article><article><span>Reports</span><strong>{formatNumber(project.reports?.length || 0)}</strong></article><article><span>Last updated</span><strong>{when(project.updatedAt)}</strong></article><article><span>Market freshness</span><strong>{when(report?.dataFreshness?.marketDataTimestamp)}</strong></article></div>{thesis && <section className="workspace-thesis-card"><span>Current Thesis · v{thesis.versionNumber}</span><h3>{thesis.statement}</h3><p>{thesis.status.replaceAll("_", " ")} · {formatNumber(thesis.confidence)}/100 confidence</p></section>}<LatestReport report={report} /></>;
}

export default function ResearchWorkspace({ readOnly = false }) {
  const [projects, setProjects] = useState([]); const [selectedId, setSelectedId] = useState(""); const [project, setProject] = useState(null);
  const [tab, setTab] = useState("Overview"); const [entry, setEntry] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const loadProjects = useCallback(async (preferredId) => {
    const payload = await request("/api/research/projects?pageSize=50");
    setProjects(payload.items || []);
    setSelectedId((current) => preferredId || current || payload.items?.[0]?.id || "");
  }, []);
  const loadProject = useCallback(async (id) => {
    if (!id) { setProject(null); return; }
    setBusy(true);
    try { setProject(await request(`/api/research/projects/${id}`)); setError(""); }
    catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }, []);
  useDeferredEffect(() => { loadProjects().catch((error) => setError(error.message)); }, [loadProjects]);
  useDeferredEffect(() => { if (selectedId) void loadProject(selectedId); }, [selectedId, loadProject]);
  async function create(title) { setBusy(true); try { const created = await request("/api/research/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, topic: title, researchType: "THEME_RESEARCH", scope: { topic: title, theme: title } }) }); await loadProjects(created.id); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  async function action(path, body = {}) { if (readOnly) return; setBusy(true); setError(""); try { await request(`/api/research/projects/${selectedId}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); setEntry(""); await Promise.all([loadProject(selectedId), loadProjects(selectedId)]); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  if (!projects.length && !selectedId) return <section className="research-workspace"><ProjectRail busy={busy} onCreate={create} onSelect={setSelectedId} projects={[]} selectedId="" readOnly={readOnly} /><div className="workspace-empty-stage"><span>Research Dossier</span><h2>Turn one-off research into a reviewable investigation.</h2><p>Create a project to preserve reports, evidence snapshots, notes, theses, comparisons, and change history.</p>{error && <p className="engine-error">{error}</p>}</div></section>;
  return <section className="research-workspace"><ProjectRail busy={busy} onCreate={create} onSelect={setSelectedId} projects={projects} selectedId={selectedId} readOnly={readOnly} /><div className="research-dossier">{project && <><header className="dossier-header"><div><span>{project.researchType.replaceAll("_", " ")} · {project.status}</span><h2>{project.title}</h2><p>{project.description || project.scopeJson?.topic || "Structured cross-system investigation"}</p></div><div><button disabled={busy || readOnly} onClick={() => action(project.status === "ARCHIVED" ? "restore" : "archive")} type="button">{project.status === "ARCHIVED" ? "Restore" : "Archive"}</button><button disabled={busy || readOnly} onClick={() => action("reports", { reportType: project.researchType, title: project.title })} type="button">Generate Report</button></div></header><nav className="dossier-tabs" aria-label="Research dossier sections">{TABS.map((value) => <button aria-pressed={tab === value} key={value} onClick={() => setTab(value)} type="button">{value}</button>)}</nav>{error && <p className="engine-error">{error}</p>}{busy && <p className="research-status">Updating the research dossier...</p>}<div className="dossier-content">{tab === "Overview" && <ProjectOverview project={project} />}{tab === "Reports" && <section className="workspace-stack"><div className="workspace-actions"><button disabled={readOnly} onClick={() => action("compare", { question: entry || `Compare the central subjects in ${project.title}.` })} type="button">Compare</button><button disabled={readOnly} onClick={() => action("changes", { question: "What changed since the previous saved report?" })} type="button">What Changed?</button></div>{project.reports?.map((report) => <LatestReport key={report.id} report={report} />)}</section>}{tab === "Thesis" && <section className="workspace-editor"><label htmlFor="workspace-entry">Research thesis</label><textarea id="workspace-entry" onChange={(e) => setEntry(e.target.value)} placeholder="State a falsifiable research thesis..." value={entry} /><div><button disabled={readOnly || !entry.trim()} onClick={() => action("thesis", { statement: entry, confidence: 50 })} type="button">Save Thesis</button><button disabled={readOnly || !project.theses?.length} onClick={() => action("thesis/review", {})} type="button">Review Thesis</button></div>{project.theses?.map((item) => <article key={item.id}><span>{item.status} · VERSION {item.versionNumber}</span><p>{item.statement}</p><small>{formatNumber(item.confidence)}/100 · {when(item.createdAt)}</small></article>)}</section>}{tab === "Notes" && <section className="workspace-editor"><label htmlFor="workspace-entry">User-authored note</label><textarea id="workspace-entry" onChange={(e) => setEntry(e.target.value)} placeholder="Your notes are context, not verified evidence." value={entry} /><button disabled={readOnly || !entry.trim()} onClick={() => action("notes", { content: entry })} type="button">Add Note</button>{project.notes?.map((item) => <article className="user-note" key={item.id}><span>USER NOTE · UNVERIFIED CONTEXT</span><p>{item.content}</p><small>{when(item.createdAt)}</small></article>)}</section>}{tab === "Timeline" && <section className="workspace-timeline">{project.timeline?.map((item) => <article key={item.id}><span>{item.type.replaceAll("_", " ")}</span><strong>{item.title}</strong><small>{when(item.at)}</small></article>)}</section>}</div><form className="workspace-followup" onSubmit={(e) => { e.preventDefault(); if (entry.trim()) action("ask", { question: entry }); }}><label htmlFor="workspace-followup">Ask a project follow-up</label><div><input id="workspace-followup" onChange={(e) => setEntry(e.target.value)} placeholder="What evidence contradicts the current thesis?" value={entry} /><button disabled={readOnly || busy || !entry.trim()} type="submit">Investigate</button></div></form></>}</div></section>;
}
