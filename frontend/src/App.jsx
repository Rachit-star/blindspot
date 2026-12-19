import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FilePlus2,
  FileText,
  GitBranch,
  GitPullRequest,
  ListChecks,
  Play,
  Upload,
} from "lucide-react";
import WatercolorBg from "./components/WatercolorBg";
import DotMatrixLoader from "./components/DotMatrixLoader";

const API_BASE = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

const SCALES = [
  { id: "mvp", label: "MVP (<1k users)" },
  { id: "growth", label: "Growth (10k–100k)" },
  { id: "high_scale", label: "High-Scale (1M+)" },
];

const KB_FACTS = [
  {
    source: "OWASP · Session Management",
    text: "Never store JWTs or refresh tokens in localStorage—any single XSS vulnerability can read every key in Web Storage.",
  },
  {
    source: "OWASP · Business Logic Security",
    text: "Always pair external payment or webhook retries with a durable Idempotency-Key so transient timeouts never cause duplicate charges.",
  },
  {
    source: "System Design Guide · Caching",
    text: "Cache-aside cuts database round-trips under read-heavy traffic, but always pair cached keys with TTLs or write-invalidation.",
  },
  {
    source: "OWASP · SSRF Prevention",
    text: "Fetching user-supplied URLs without scheme and IP allowlists exposes internal services and cloud metadata (169.254.169.254).",
  },
  {
    source: "Twelve-Factor App · Factor VI",
    text: "Processes must be stateless and share-nothing—storing user sessions in local server memory breaks horizontal scaling.",
  },
  {
    source: "System Design Guide · Resilience",
    text: "Immediate back-to-back retries during an outage amplify load into a Retry Storm; combine exponential backoff, jitter, and circuit breakers.",
  },
  {
    source: "OWASP · Logging Cheat Sheet",
    text: "Redact PII, SSNs, and bearer tokens before emitting log entries—downstream log shippers cannot scrub secrets already written to disk.",
  },
  {
    source: "OWASP · Query Parameterization",
    text: "Manually escaping SQL strings is error-prone; parameterized queries force the database driver to keep query structure separate from user data.",
  },
  {
    source: "Twelve-Factor App · Factor III",
    text: "Keep credentials and environment-specific config strictly in environment variables—never committed inside repository files.",
  },
  {
    source: "System Design Guide · Asynchronism",
    text: "Offloading slow work like PDF rendering or SMS/email to a background queue keeps API request threads responsive under traffic spikes.",
  },
];

const STOP = new Set(["the", "a", "an", "and", "or", "in", "on", "to", "of", "for", "with", "is", "are", "via", "by"]);
const wordsOf = (s) => (s.toLowerCase().match(/[a-z0-9_]+/g) || []).filter((w) => !STOP.has(w));

function BlindSpotLogo() {
  return (
    <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="rgba(94, 234, 212, 0.12)" stroke="rgba(94, 234, 212, 0.4)" strokeWidth="1.2" />
      <path d="M16 6.5A9.5 9.5 0 1 1 7.2 19.6" stroke="#e2e8f0" strokeWidth="2" strokeLinecap="round" />
      <path d="M16 10.5A5.5 5.5 0 0 1 21.5 16" stroke="#5eead4" strokeWidth="2" strokeLinecap="round" />
      <circle cx="11.5" cy="11.5" r="2.4" fill="#fb7185" />
    </svg>
  );
}

function mapFindingsToLines(specText, findings) {
  const rawLines = specText.split("\n");
  const sentences = [];
  rawLines.forEach((line, lineIdx) => {
    const parts = line.split(/(?<=[.!?])\s+/);
    parts.forEach((part) => {
      if (part.trim()) sentences.push({ lineIdx, text: part, words: new Set(wordsOf(part)), hits: [] });
    });
  });

  findings.forEach((f, fIdx) => {
    const claimLower = (f.claim || "").toLowerCase();
    const claimWords = wordsOf(f.claim || "");
    let best = null;
    let bestScore = 0;

    for (const s of sentences) {
      if (claimLower && s.text.toLowerCase().includes(claimLower.slice(0, 28))) {
        best = s;
        bestScore = 99;
        break;
      }
      if (!claimWords.length) continue;
      const overlap =
        claimWords.filter((w) => s.words.has(w)).length /
        Math.sqrt(claimWords.length * (s.words.size || 1));
      if (overlap > bestScore) {
        bestScore = overlap;
        best = s;
      }
    }
    if (best && bestScore >= 0.22) {
      best.hits.push({ fIdx, severity: f.severity });
    }
  });

  return rawLines.map((line, lineIdx) => ({
    lineIdx,
    raw: line,
    segments: sentences.filter((s) => s.lineIdx === lineIdx),
  }));
}

function ScoreRing({ score }) {
  const color = score >= 75 ? "var(--ok)" : score >= 45 ? "var(--high)" : "var(--critical)";
  const r = 20;
  const circ = 2 * Math.PI * r;
  const offset = circ - (score / 100) * circ;
  return (
    <div className="ring-wrap">
      <svg width="50" height="50" style={{ transform: "rotate(-90deg)" }}>
        <circle cx="25" cy="25" r={r} fill="none" stroke="var(--border)" strokeWidth="4" />
        <circle
          cx="25"
          cy="25"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="4"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      </svg>
      <span className="ring-val" style={{ color }}>{score}</span>
    </div>
  );
}

export default function App() {
  const [samples, setSamples] = useState([]);
  const [spec, setSpec] = useState("");
  const [docName, setDocName] = useState("architecture-spec.md");
  const [scale, setScale] = useState("growth");
  const [loading, setLoading] = useState(false);
  const [factIdx, setFactIdx] = useState(0);
  const [error, setError] = useState("");
  const [report, setReport] = useState(null);
  const [history, setHistory] = useState([]);

  const [view, setView] = useState("redline");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [copiedKey, setCopiedKey] = useState(null);
  const [checked, setChecked] = useState({});

  useEffect(() => {
    fetch(`${API_BASE}/samples`)
      .then((r) => r.json())
      .then((d) => setSamples(d.samples || []))
      .catch(() => {});
  }, []);

  // Pick a random KB fact on audit start and rotate every 11 seconds
  useEffect(() => {
    if (!loading) return;
    setFactIdx(Math.floor(Math.random() * KB_FACTS.length));
    const id = setInterval(() => {
      setFactIdx((prev) => {
        let next = Math.floor(Math.random() * KB_FACTS.length);
        if (next === prev) next = (prev + 1) % KB_FACTS.length;
        return next;
      });
    }, 11000);
    return () => clearInterval(id);
  }, [loading]);

  const runAudit = async (overrideSpec, overrideScale, overrideName) => {
    const text = (overrideSpec ?? spec).trim();
    const targetScale = overrideScale ?? scale;
    const title = overrideName ?? docName;
    if (text.length < 10) {
      setError("Write or paste a short architecture description on the sheet (or pick a sample from the sidebar).");
      return;
    }
    setLoading(true);
    setError("");
    setSelectedIdx(0);
    setChecked({});
    setView("redline");

    try {
      const res = await fetch(`${API_BASE}/audit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ spec: text, scale: targetScale }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Audit failed");
      setReport(data);

      if (data.status === "ok") {
        setHistory((prev) => [
          { id: Date.now(), name: title, scale: targetScale, spec: text, report: data },
          ...prev.filter((h) => h.spec !== text),
        ].slice(0, 4));
      }
    } catch (err) {
      setError(err.message || `Cannot reach backend at ${API_BASE}`);
    } finally {
      setLoading(false);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setDocName(file.name);
      setSpec(String(reader.result || "").slice(0, 12000));
      setReport(null);
      setError("");
    };
    reader.readAsText(file);
  };

  const copyFix = (key, text) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1400);
  };

  const exportMd = () => {
    if (!report) return;
    const md = [
      `# BlindSpot Architecture Review (${scale.toUpperCase()})`,
      "",
      `> ${report.summary}`,
      "",
      ...report.findings.flatMap((f, i) => [
        `## ${i + 1}. [${f.severity.toUpperCase()}] ${f.title}`,
        `- **Flagged:** ${f.claim}`,
        `- **Risk:** ${f.issue}`,
        `- **Fix:** ${f.fix}`,
        `- **Citation:** [${f.citation.doc_title} (${f.citation.section})](${f.citation.source_url})`,
        "",
      ]),
    ].join("\n");
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "blindspot-review.md";
    a.click();
    URL.revokeObjectURL(url);
  };

  const lineCount = Math.max(16, spec.split("\n").length);

  const score = useMemo(() => {
    if (!report || report.status !== "ok") return 0;
    const p = report.counts.critical * 22 + report.counts.high * 12 + report.counts.medium * 5;
    return Math.max(12, Math.min(98, 100 - p));
  }, [report]);

  const annotatedLines = useMemo(() => {
    if (!report || report.status !== "ok") return [];
    return mapFindingsToLines(spec, report.findings);
  }, [spec, report]);

  const activeFinding = report?.findings?.[selectedIdx] || null;
  const activeFact = KB_FACTS[factIdx];

  return (
    <div className="app-shell">
      <WatercolorBg />

      {/* LEFT SIDEBAR RAIL */}
      <aside className="rail">
        <div className="brand">
          <BlindSpotLogo />
          <span className="brand-title">BlindSpot</span>
        </div>

        <div className="rail-actions">
          <button
            className="btn"
            style={{ padding: "7px 8px", fontSize: 12 }}
            onClick={() => {
              setSpec("");
              setDocName("architecture-spec.md");
              setReport(null);
              setError("");
            }}
          >
            <FilePlus2 size={13} /> New
          </button>
          <label className="btn" style={{ padding: "7px 8px", fontSize: 12 }}>
            <Upload size={13} /> Import
            <input type="file" accept=".md,.txt" hidden onChange={handleFileUpload} />
          </label>
        </div>

        <div className="rail-section">
          <span className="rail-label">Target Scale</span>
          <div className="scale-stack">
            {SCALES.map((s) => (
              <button
                key={s.id}
                className={`rail-btn ${scale === s.id ? "active" : ""}`}
                onClick={() => setScale(s.id)}
              >
                <span>{s.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="rail-section">
          <span className="rail-label">Sample Specs</span>
          {samples.map((s) => (
            <button
              key={s.id}
              className={`rail-btn ${docName === `${s.id}.md` ? "active" : ""}`}
              onClick={() => {
                const name = `${s.id}.md`;
                setDocName(name);
                setSpec(s.spec);
                setScale(s.scale);
                runAudit(s.spec, s.scale, name);
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 7, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                <FileCode2 size={13} /> {s.label}
              </span>
            </button>
          ))}
        </div>

        {history.length > 0 && (
          <div className="rail-section">
            <span className="rail-label">Recent Audits</span>
            {history.map((h) => (
              <button
                key={h.id}
                className="rail-btn"
                onClick={() => {
                  setDocName(h.name);
                  setSpec(h.spec);
                  setScale(h.scale);
                  setReport(h.report);
                  setSelectedIdx(0);
                }}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  <Clock size={12} /> {h.name}
                </span>
              </button>
            ))}
          </div>
        )}
      </aside>

      {/* MAIN WORKSPACE */}
      <main className="main-stage">
        {error && <div className="error-banner">{error}</div>}

        {/* EDITOR SHEET */}
        {!report && !loading && (
          <section className="sheet">
            <div className="sheet-bar">
              <div className="file-tab">
                <FileText size={14} color="var(--accent)" />
                <span>{docName}</span>
                <span style={{ color: "var(--muted)", fontSize: 11.5 }}>
                  · {spec.length.toLocaleString()} chars · Ctrl+Enter
                </span>
              </div>

              <button className="btn btn-primary" onClick={() => runAudit()}>
                <Play size={13} /> Run Spec Audit
              </button>
            </div>

            <div className="editor-body">
              <div className="gutter">
                {Array.from({ length: lineCount }, (_, i) => (
                  <div key={i}>{String(i + 1).padStart(2, "0")}</div>
                ))}
              </div>
              <textarea
                className="sheet-textarea"
                placeholder={`// Write or paste any architecture spec, RFC, bulleted design, or Mermaid diagram...\n// Or click a Sample Spec in the left rail to run an instant audit.\n\nExample:\nUsers log in and receive a JWT stored in browser localStorage.\nCheckout synchronously calls Stripe, generates a PDF invoice, and retries 5 times immediately on timeout.\nAll catalog reads hit Postgres directly with no caching layer.`}
                value={spec}
                onChange={(e) => setSpec(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") runAudit();
                }}
              />
            </div>
          </section>
        )}

        {/* SOUND-BARS DOT MATRIX LOADER + 11s ROTATING FACTS */}
        {loading && (
          <section className="loading-sheet">
            <div className="loader-wrap">
              <DotMatrixLoader speed={1.25} />
              <div className="loader-status">
                AUDITING {docName.toUpperCase()} · HYBRID SEARCH &amp; RERANKING
              </div>
              <div key={factIdx} className="fact-box">
                <span className="fact-source">{activeFact.source}</span>
                <p className="fact-text">{activeFact.text}</p>
              </div>
            </div>
          </section>
        )}

        {/* GUARDRAIL VIEW */}
        {report && !loading && report.status === "insufficient_detail" && (
          <section className="inspector-card high">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="pill high"><AlertTriangle size={12} /> Needs More Detail</span>
            </div>
            <h3>{report.summary}</h3>
            <div className="block-label">Add these details to your spec and re-run:</div>
            <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.75, fontSize: 13.5 }}>
              {report.clarifying_questions.map((q, i) => <li key={i}>{q}</li>)}
            </ul>
            <button className="btn btn-primary" style={{ alignSelf: "flex-start" }} onClick={() => setReport(null)}>
              <ArrowLeft size={14} /> Back to Document
            </button>
          </section>
        )}

        {/* IN-PLACE REDLINE WORKBENCH */}
        {report && !loading && report.status === "ok" && (
          <>
            <div className="ribbon">
              <div className="score-cluster">
                <ScoreRing score={score} />
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 4 }}>
                    <span className="pill critical">{report.counts.critical} Critical</span>
                    <span className="pill high">{report.counts.high} High</span>
                    <span className="pill medium">{report.counts.medium} Medium</span>
                    <span className="pill neutral">{(report.trace.latency_ms / 1000).toFixed(1)}s</span>
                  </div>
                  <p className="body-copy" style={{ fontSize: 13, color: "var(--muted)" }}>{report.summary}</p>
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <div className="seg-group">
                  <button className={`seg-btn ${view === "redline" ? "active" : ""}`} onClick={() => setView("redline")}>
                    <GitPullRequest size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                    Redline
                  </button>
                  <button className={`seg-btn ${view === "pipeline" ? "active" : ""}`} onClick={() => setView("pipeline")}>
                    <GitBranch size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                    RAG Map ({report.trace.claims.length})
                  </button>
                  <button className={`seg-btn ${view === "checklist" ? "active" : ""}`} onClick={() => setView("checklist")}>
                    <ListChecks size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                    Checklist ({Object.values(checked).filter(Boolean).length}/{report.findings.length})
                  </button>
                </div>
                <button className="btn" onClick={() => setReport(null)}>
                  <ArrowLeft size={13} /> Edit
                </button>
                <button className="btn" onClick={exportMd}>
                  <Download size={13} /> .md
                </button>
              </div>
            </div>

            {view === "redline" && (
              <div className="redline-grid">
                <section className="doc-viewer">
                  <div className="pane-head">
                    <span><FileText size={12} style={{ verticalAlign: "-2px", marginRight: 5 }} /> {docName} (Click Flagged Lines)</span>
                    <span>{scale.toUpperCase()}</span>
                  </div>
                  <div className="doc-lines">
                    {annotatedLines.map((line) => {
                      const hasFlag = line.segments.some((s) => s.hits.length > 0);
                      return (
                        <div key={line.lineIdx} className={`doc-line ${hasFlag ? "has-flag" : ""}`}>
                          <span className="line-num">{String(line.lineIdx + 1).padStart(2, "0")}</span>
                          <span>
                            {line.segments.length === 0 ? "\u00A0" : line.segments.map((seg, sIdx) => {
                              if (seg.hits.length === 0) return <span key={sIdx}>{seg.text} </span>;
                              const primary = seg.hits[0];
                              const isSel = seg.hits.some((h) => h.fIdx === selectedIdx);
                              return (
                                <span
                                  key={sIdx}
                                  className={`annotated-seg ${primary.severity} ${isSel ? "selected" : ""}`}
                                  onClick={() => setSelectedIdx(primary.fIdx)}
                                >
                                  {seg.text}
                                  <span className="inline-tag">#{primary.fIdx + 1}</span>
                                </span>
                              );
                            })}{" "}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="inspector">
                  {activeFinding && (
                    <div className={`inspector-card ${activeFinding.severity}`}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <span className={`pill ${activeFinding.severity}`}>
                          Issue #{selectedIdx + 1} · {activeFinding.severity}
                        </span>
                        <span className="pill neutral">{activeFinding.category}</span>
                      </div>

                      <h3>{activeFinding.title}</h3>

                      <div>
                        <div className="block-label">Why It Breaks</div>
                        <p className="body-copy">{activeFinding.issue}</p>
                      </div>

                      <div className="fix-box">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 5 }}>
                          <span className="block-label" style={{ margin: 0 }}>Concrete Fix</span>
                          <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={() => copyFix("main", activeFinding.fix)}>
                            {copiedKey === "main" ? <><Check size={11} /> Copied</> : <><Copy size={11} /> Copy Fix</>}
                          </button>
                        </div>
                        <p className="body-copy">{activeFinding.fix}</p>
                      </div>

                      {activeFinding.quote && <blockquote className="quote-strip">"{activeFinding.quote}"</blockquote>}

                      <a className="btn" style={{ alignSelf: "flex-start", textDecoration: "none" }} href={activeFinding.citation.source_url} target="_blank" rel="noreferrer">
                        {activeFinding.citation.doc_title} · {activeFinding.citation.section}
                        <ExternalLink size={12} />
                      </a>
                    </div>
                  )}

                  <div className="finding-index">
                    <div className="pane-head">All Findings ({report.findings.length})</div>
                    {report.findings.map((f, idx) => (
                      <button
                        key={idx}
                        className={`index-row ${idx === selectedIdx ? "active" : ""}`}
                        onClick={() => setSelectedIdx(idx)}
                      >
                        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span className={`pill ${f.severity}`} style={{ padding: "1px 6px", fontSize: 10 }}>#{idx + 1}</span>
                          {f.title}
                        </span>
                        <span style={{ fontSize: 11, color: "var(--muted)", fontFamily: "var(--mono)" }}>{f.category}</span>
                      </button>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {view === "pipeline" && (
              <div className="claim-grid">
                {report.trace.claims.map((c, idx) => {
                  const matchedDocs = report.trace.evidence.filter((e) => e.matched_claim === c.claim);
                  return (
                    <div key={idx} className="claim-card">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span className="pill neutral">Claim #{idx + 1}</span>
                        <span className="pill neutral">{c.category}</span>
                      </div>
                      <strong style={{ fontSize: 13.5 }}>{c.claim}</strong>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 11.5, color: "var(--accent-2)" }}>
                        Query: "{c.query}"
                      </div>
                      <div className="block-label" style={{ marginTop: 4 }}>Retrieved & Reranked Evidence</div>
                      {matchedDocs.length === 0 ? (
                        <span style={{ fontSize: 12, color: "var(--muted)" }}>Merged into higher-ranked shared evidence</span>
                      ) : (
                        matchedDocs.map((e) => (
                          <div key={e.chunk_id} className="evidence-mini">
                            <a href={e.source_url} target="_blank" rel="noreferrer" style={{ color: "var(--ink)", fontWeight: 600, textDecoration: "none" }}>
                              {e.doc_title} ↗
                            </a>
                            <span style={{ color: "var(--muted)" }}>{e.section}</span>
                            <div style={{ display: "flex", gap: 6, marginTop: 2, fontFamily: "var(--mono)", fontSize: 11 }}>
                              <span>Vec: #{e.vector_rank ?? "—"}</span>·
                              <span>BM25: #{e.bm25_rank ?? "—"}</span>·
                              <span style={{ color: "var(--ok)", fontWeight: 700 }}>Rerank: {e.rerank_score}</span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {view === "checklist" && (
              <div className="finding-index">
                {report.findings.map((f, idx) => {
                  const isDone = !!checked[idx];
                  return (
                    <label
                      key={idx}
                      className="index-row"
                      style={{ alignItems: "flex-start", opacity: isDone ? 0.55 : 1 }}
                    >
                      <div style={{ display: "flex", gap: 11, alignItems: "flex-start" }}>
                        <input
                          type="checkbox"
                          checked={isDone}
                          onChange={() => setChecked((p) => ({ ...p, [idx]: !p[idx] }))}
                          style={{ marginTop: 3 }}
                        />
                        <div>
                          <div style={{ fontWeight: 700, textDecoration: isDone ? "line-through" : "none", marginBottom: 3 }}>
                            {f.title}
                          </div>
                          <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.5 }}>{f.fix}</div>
                        </div>
                      </div>
                      <span className={`pill ${f.severity}`}>{f.severity}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}