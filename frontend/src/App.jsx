import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Layers,
  ListChecks,
  Maximize2,
  Minimize2,
  Play,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";

const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";
const HISTORY_KEY = "blindspot_audit_history_v1";

const SCALES = [
  { id: "mvp", label: "MVP (<1k)" },
  { id: "growth", label: "Growth (10k–100k)" },
  { id: "high_scale", label: "High-Scale (1M+)" },
];

const PIPELINE_STEPS = [
  "Extracting atomic architecture claims",
  "Running parallel BM25 + Qdrant RRF search",
  "Neural cross-encoder reranking",
  "Verifying citations & grounding report",
];

/* React Bits-inspired CountUp */
function CountUp({ target }) {
  const [val, setVal] = useState(0);
  useEffect(() => {
    let raf;
    const start = performance.now();
    const duration = 550;
    const tick = (now) => {
      const p = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(Math.round(eased * target));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return <>{val}</>;
}

/* React Bits-inspired SpotlightCard */
function SpotlightCard({ className = "", children }) {
  const handleMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty("--mx", `${e.clientX - rect.left}px`);
    e.currentTarget.style.setProperty("--my", `${e.clientY - rect.top}px`);
  };
  return (
    <article className={`spotlight-card ${className}`} onMouseMove={handleMove}>
      {children}
    </article>
  );
}

export default function App() {
  const [samples, setSamples] = useState([]);
  const [activeSampleId, setActiveSampleId] = useState(null);
  const [spec, setSpec] = useState("");
  const [scale, setScale] = useState("growth");
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState(0);
  const [error, setError] = useState("");
  const [report, setReport] = useState(null);

  // UX Controls
  const [activeTab, setActiveTab] = useState("findings");
  const [filter, setFilter] = useState("all");
  const [collapsedIds, setCollapsedIds] = useState({});
  const [checkedFixes, setCheckedFixes] = useState({});
  const [copiedId, setCopiedId] = useState(null);
  const [focusMode, setFocusMode] = useState(false);
  const [history, setHistory] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    } catch {
      return [];
    }
  });

  useEffect(() => {
    fetch(`${API_BASE}/samples`)
      .then((r) => r.json())
      .then((data) => setSamples(data.samples || []))
      .catch(() => {});
  }, []);

  // Animate 4-step pipeline stepper while waiting on backend
  useEffect(() => {
    if (!loading) return;
    setLoadingStep(0);
    const timers = [
      setTimeout(() => setLoadingStep(1), 1100),
      setTimeout(() => setLoadingStep(2), 2600),
      setTimeout(() => setLoadingStep(3), 4500),
    ];
    return () => timers.forEach(clearTimeout);
  }, [loading]);

  const handleLoadSample = (s) => {
    setActiveSampleId(s.id);
    setSpec(s.spec);
    setScale(s.scale);
    setError("");
  };

  const handleRunAudit = async () => {
    if (spec.trim().length < 10) {
      setError("Paste a short architecture or tech spec (at least a couple sentences).");
      return;
    }
    setLoading(true);
    setError("");
    setActiveTab("findings");
    setFilter("all");
    setCollapsedIds({});
    setCheckedFixes({});

    try {
      const res = await fetch(`${API_BASE}/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ spec, scale }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Audit request failed");
      setReport(data);

      if (data.status === "ok") {
        const entry = {
          id: Date.now(),
          preview: spec.trim().slice(0, 48).replace(/\s+/g, " "),
          scale,
          spec,
          report: data,
        };
        const updated = [entry, ...history.filter((h) => h.spec !== spec)].slice(0, 5);
        setHistory(updated);
        try {
          localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
        } catch {}
      }
    } catch (err) {
      setError(err.message || `Could not connect to backend at ${API_BASE}`);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !loading) {
      handleRunAudit();
    }
  };

  const copyText = (key, text) => {
    navigator.clipboard.writeText(text);
    setCopiedId(key);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const exportMarkdown = () => {
    if (!report) return;
    const lines = [
      `# BlindSpot Architecture Audit (${scale.toUpperCase()})`,
      "",
      `> ${report.summary}`,
      "",
      `**Counts:** ${report.counts.critical} Critical · ${report.counts.high} High · ${report.counts.medium} Medium`,
      "",
      ...report.findings.flatMap((f, i) => [
        `## ${i + 1}. [${f.severity.toUpperCase()}] ${f.title} (${f.category})`,
        `- **Flagged:** ${f.claim}`,
        `- **Risk:** ${f.issue}`,
        `- **Fix:** ${f.fix}`,
        `- **Source:** [${f.citation.doc_title} — ${f.citation.section}](${f.citation.source_url})`,
        "",
      ]),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "blindspot-audit.md";
    a.click();
    URL.revokeObjectURL(url);
  };

  const readinessScore = useMemo(() => {
    if (!report || report.status !== "ok") return 0;
    const penalty =
      report.counts.critical * 22 + report.counts.high * 12 + report.counts.medium * 5;
    return Math.max(12, Math.min(98, 100 - penalty));
  }, [report]);

  const scoreColor =
    readinessScore >= 75 ? "#10b981" : readinessScore >= 45 ? "#f59e0b" : "#ef4444";

  const filteredFindings = useMemo(() => {
    if (!report?.findings) return [];
    if (filter === "all") return report.findings;
    return report.findings.filter((f) => f.severity === filter || f.category === filter);
  }, [report, filter]);

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <div className="logo-box">
            <ShieldAlert size={18} color="#818cf8" />
          </div>
          <span className="brand-name">BlindSpot</span>
          <span className="brand-sub">Architecture & Security Spec Auditor</span>
        </div>

        <div className="header-actions">
          <span className="shiny-pill">
            Hybrid BM25 + Qdrant + Nemotron Rerank · 2,500 Docs
          </span>
          {report && (
            <button className="chip-btn" onClick={() => setFocusMode(!focusMode)}>
              {focusMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
              {focusMode ? "Show Editor" : "Focus Report"}
            </button>
          )}
        </div>
      </header>

      <main className={`workspace ${focusMode ? "focus-mode" : ""}`}>
        {/* LEFT PANE: INPUT */}
        {!focusMode && (
          <section className="pane input-pane">
            <div className="label-row">
              <span className="section-label">1. Sample Specs</span>
              {spec && (
                <button
                  className="chip-btn"
                  onClick={() => {
                    setSpec("");
                    setActiveSampleId(null);
                    setError("");
                  }}
                >
                  <Trash2 size={12} /> Clear
                </button>
              )}
            </div>
            <div className="pills">
              {samples.map((s) => (
                <button
                  key={s.id}
                  className={`chip-btn ${activeSampleId === s.id ? "active" : ""}`}
                  onClick={() => handleLoadSample(s)}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="label-row">
              <span className="section-label">2. Target Scale</span>
            </div>
            <div className="segmented">
              {SCALES.map((sc) => (
                <button
                  key={sc.id}
                  className={`seg-btn ${scale === sc.id ? "active" : ""}`}
                  onClick={() => setScale(sc.id)}
                >
                  {sc.label}
                </button>
              ))}
            </div>

            <div className="label-row">
              <span className="section-label">3. System Design / Tech Spec</span>
              <span className="muted-hint">{spec.length.toLocaleString()} / 12,000</span>
            </div>
            <textarea
              className="spec-input"
              placeholder="Describe auth, DB, caching, external APIs, background jobs, file uploads, or paste a Mermaid diagram..."
              value={spec}
              onChange={(e) => {
                setSpec(e.target.value);
                setActiveSampleId(null);
              }}
              onKeyDown={handleKeyDown}
            />

            {error && <div className="error-box">{error}</div>}

            <button className="run-btn" onClick={handleRunAudit} disabled={loading}>
              <Play size={15} />
              {loading ? "Auditing Architecture..." : "Run Architecture Audit"}
              {!loading && <span className="kbd">Ctrl + Enter</span>}
            </button>

            {history.length > 0 && (
              <div className="history-box">
                <span className="section-label">Recent Audits</span>
                {history.slice(0, 3).map((h) => (
                  <button
                    key={h.id}
                    className="history-item"
                    onClick={() => {
                      setSpec(h.spec);
                      setScale(h.scale);
                      setReport(h.report);
                      setActiveTab("findings");
                    }}
                  >
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {h.preview}...
                    </span>
                    <span className="badge neutral">{h.scale}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        {/* RIGHT PANE: STRUCTURED REPORT */}
        <section className="pane">
          {!report && !loading && (
            <div className="empty-state">
              <Layers size={40} color="#6366f1" />
              <div style={{ fontSize: 17, fontWeight: 700, color: "var(--text)" }}>
                Ready to Stress-Test Your Architecture
              </div>
              <div style={{ maxWidth: 440, fontSize: 13.5, lineHeight: 1.55 }}>
                Pick a sample spec or paste your own system design. BlindSpot extracts architectural claims, runs Hybrid Search + Neural Reranking across 2,500 OWASP, System Design, and 12-Factor chunks, and outputs a verified review.
              </div>
            </div>
          )}

          {loading && (
            <div className="empty-state">
              <Sparkles size={34} color="#818cf8" />
              <div style={{ fontSize: 16, fontWeight: 700, color: "var(--text)" }}>
                Running 3-Stage Hybrid RAG Pipeline
              </div>
              <div className="stepper">
                {PIPELINE_STEPS.map((label, idx) => {
                  const status =
                    idx < loadingStep ? "done" : idx === loadingStep ? "active" : "";
                  return (
                    <div key={label} className={`step-row ${status}`}>
                      {status === "done" ? (
                        <CheckCircle2 size={15} color="#10b981" />
                      ) : (
                        <Activity size={15} />
                      )}
                      <span>{label}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {report && !loading && report.status === "insufficient_detail" && (
            <div className="overview-grid" style={{ gridTemplateColumns: "1fr" }}>
              <div className="summary-col">
                <div className="pills">
                  <span className="badge high">
                    <AlertTriangle size={13} /> Needs More Detail
                  </span>
                </div>
                <p className="summary-text">{report.summary}</p>
                <ul className="questions-list">
                  {report.clarifying_questions.map((q, i) => (
                    <li key={i}>{q}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {report && !loading && report.status === "ok" && (
            <>
              {/* Score + Executive Summary */}
              <div className="overview-grid">
                <div className="score-tile">
                  <div className="score-num" style={{ color: scoreColor }}>
                    <CountUp target={readinessScore} />
                  </div>
                  <div className="score-label">Readiness / 100</div>
                </div>
                <div className="summary-col">
                  <div className="label-row">
                    <div className="pills">
                      <span className="badge critical">{report.counts.critical} Critical</span>
                      <span className="badge high">{report.counts.high} High</span>
                      <span className="badge medium">{report.counts.medium} Medium</span>
                      <span className="badge neutral">
                        <Clock size={12} /> {(report.trace.latency_ms / 1000).toFixed(1)}s
                      </span>
                    </div>
                    <button className="chip-btn" onClick={exportMarkdown}>
                      <Download size={12} /> Export .md
                    </button>
                  </div>
                  <p className="summary-text">{report.summary}</p>
                </div>
              </div>

              {/* Navigation Tabs */}
              <div className="tabs-bar">
                <div className="tab-group">
                  <button
                    className={`tab-btn ${activeTab === "findings" ? "active" : ""}`}
                    onClick={() => setActiveTab("findings")}
                  >
                    <ShieldAlert size={14} /> Findings ({report.findings.length})
                  </button>
                  <button
                    className={`tab-btn ${activeTab === "checklist" ? "active" : ""}`}
                    onClick={() => setActiveTab("checklist")}
                  >
                    <ListChecks size={14} /> Fix Checklist
                  </button>
                  <button
                    className={`tab-btn ${activeTab === "trace" ? "active" : ""}`}
                    onClick={() => setActiveTab("trace")}
                  >
                    <Activity size={14} /> RAG Trace ({report.trace.evidence.length})
                  </button>
                </div>

                {activeTab === "findings" && (
                  <div className="pills">
                    {["all", "critical", "high", "security", "scalability", "reliability"].map((f) => (
                      <button
                        key={f}
                        className={`chip-btn ${filter === f ? "active" : ""}`}
                        onClick={() => setFilter(f)}
                        style={{ textTransform: "capitalize", padding: "4px 9px" }}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* TAB 1: FINDINGS */}
              {activeTab === "findings" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {filteredFindings.length === 0 ? (
                    <div className="detail-box" style={{ textAlign: "center", padding: 24 }}>
                      No findings match the "{filter}" filter.
                    </div>
                  ) : (
                    filteredFindings.map((f, idx) => {
                      const isCollapsed = !!collapsedIds[idx];
                      return (
                        <SpotlightCard key={idx} className={f.severity}>
                          <div
                            className="finding-top"
                            onClick={() =>
                              setCollapsedIds((p) => ({ ...p, [idx]: !p[idx] }))
                            }
                          >
                            <h3 className="finding-title">{f.title}</h3>
                            <div className="pills" style={{ flexShrink: 0 }}>
                              <span className={`badge ${f.severity}`}>{f.severity}</span>
                              <span className="badge neutral">{f.category}</span>
                              {isCollapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                            </div>
                          </div>

                          {!isCollapsed && (
                            <>
                              <p className="flag-line">
                                <strong>Flagged:</strong> <code>{f.claim}</code>
                              </p>

                              <div className="finding-grid">
                                <div className="detail-box">
                                  <div className="detail-box-head">Why It Breaks</div>
                                  {f.issue}
                                </div>
                                <div className="detail-box">
                                  <div className="detail-box-head">
                                    <span>Recommended Fix</span>
                                    <button
                                      className="chip-btn"
                                      style={{ padding: "2px 7px", fontSize: 11 }}
                                      onClick={() => copyText(`fix-${idx}`, f.fix)}
                                    >
                                      {copiedId === `fix-${idx}` ? (
                                        <>
                                          <Check size={11} color="#10b981" /> Copied
                                        </>
                                      ) : (
                                        <>
                                          <Copy size={11} /> Copy Fix
                                        </>
                                      )}
                                    </button>
                                  </div>
                                  {f.fix}
                                </div>
                              </div>

                              {f.quote && <blockquote className="quote-box">"{f.quote}"</blockquote>}

                              <div className="card-footer">
                                <a
                                  className="cite-link"
                                  href={f.citation.source_url}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {f.citation.doc_title} · {f.citation.section}
                                  <ExternalLink size={12} />
                                </a>
                              </div>
                            </>
                          )}
                        </SpotlightCard>
                      );
                    })
                  )}
                </div>
              )}

              {/* TAB 2: ACTIONABLE FIX CHECKLIST */}
              {activeTab === "checklist" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                  {report.findings.map((f, idx) => {
                    const done = !!checkedFixes[idx];
                    return (
                      <label key={idx} className={`checklist-item ${done ? "checked" : ""}`}>
                        <input
                          type="checkbox"
                          checked={done}
                          onChange={() =>
                            setCheckedFixes((p) => ({ ...p, [idx]: !p[idx] }))
                          }
                          style={{ marginTop: 3, accentColor: "#6366f1" }}
                        />
                        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
                          <div className="label-row">
                            <span className="cl-title" style={{ fontWeight: 600, fontSize: 13.5 }}>
                              {f.title}
                            </span>
                            <span className={`badge ${f.severity}`}>{f.severity}</span>
                          </div>
                          <span style={{ fontSize: 12.5, color: "#cbd5e1", lineHeight: 1.5 }}>
                            {f.fix}
                          </span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* TAB 3: RAG TRACE */}
              {activeTab === "trace" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="detail-box">
                    <div className="detail-box-head">
                      Stage 1 · Extracted Claims & Rewritten Search Queries
                    </div>
                    <ul className="questions-list">
                      {report.trace.claims.map((c, i) => (
                        <li key={i}>
                          <strong>{c.claim}</strong> →{" "}
                          <code style={{ color: "#a5b4fc" }}>{c.query}</code>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="detail-box" style={{ overflowX: "auto" }}>
                    <div className="detail-box-head">
                      Stage 2 · Hybrid Retrieval (Qdrant + BM25 + RRF → Rerank)
                    </div>
                    <table className="trace-table">
                      <thead>
                        <tr>
                          <th>Document & Section</th>
                          <th>Vector</th>
                          <th>BM25</th>
                          <th>RRF</th>
                          <th>Rerank</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.trace.evidence.map((e) => (
                          <tr key={e.chunk_id}>
                            <td>
                              <a
                                href={e.source_url}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: "#a5b4fc", textDecoration: "none", fontWeight: 500 }}
                              >
                                {e.doc_title}
                              </a>
                              <div style={{ color: "var(--muted)", fontSize: 11 }}>{e.section}</div>
                            </td>
                            <td>{e.vector_rank ?? "—"}</td>
                            <td>{e.bm25_rank ?? "—"}</td>
                            <td>{e.rrf_score}</td>
                            <td>
                              <div className="score-bar-wrap">
                                <div className="score-bar">
                                  <div
                                    className="score-bar-fill"
                                    style={{
                                      width: `${Math.min(100, Math.max(15, e.rerank_score * 2500))}%`,
                                    }}
                                  />
                                </div>
                                <span style={{ color: "#10b981", fontWeight: 600 }}>
                                  {e.rerank_score}
                                </span>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}