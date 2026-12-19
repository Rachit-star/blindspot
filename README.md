# BlindSpot — Architecture & Security Spec Auditor

> **Pre-build redline review for system designs.** Paste an engineering spec, bulleted RFC, or Mermaid diagram—BlindSpot decomposes your architectural decisions, searches **2,500+ OWASP, System Design, and Twelve-Factor standards**, and returns a scale-aware audit with clickable citations.

- **Live App:** `https://your-vercel-url.vercel.app` *(replace with your Vercel link)*
- **API Docs:** `https://blindspot-lf8f.onrender.com/docs`

---

## Why BlindSpot? (Not Just Another PDF Chatbot)

Most RAG demos wrap a chat box around an uploaded PDF. BlindSpot shifts RAG from **chat Q&A** to **structured workflow automation**:
- **Zero-upload UX:** Pre-indexed with authoritative engineering standards—users paste a spec (or click a sample) and immediately get a structured audit.
- **Why RAG + LLM is required here:** Static linters (Hadolint, ESLint, `EXPLAIN ANALYZE`) catch syntax, not free-text architectural trade-offs (*"store JWT in `localStorage` and synchronously generate PDFs inside checkout"*).
- **Scale-aware reviews:** Switch between **MVP (<1k)**, **Growth (10k–100k)**, and **High-Scale (1M+)** right in the UI to re-audit the same design for different traffic constraints.
- **Zero hallucinated links:** Every finding cites a labeled evidence block (`E1..E14`) that Python deterministically verifies against retrieved chunks before attaching real URLs.

---

## How the 3-Stage Hybrid RAG Pipeline Works

### 1. Offline Ingestion (`backend/ingest.py`)
```text
170+ Open-Source Docs (OWASP + System Design Guides + Twelve-Factor App)
   │
   ▼  Header-aware Markdown splitting (#, ##, ###)
2,500 Clean Chunks (+ doc_title, section, category, live source_url)
   │
   ├──► Qdrant Vector DB  (nemotron-3.5-embed-1b, input_type="passage")
   └──► BM25 Index        (rank-bm25 lexical tokens for exact terms)
```
- **Why header-aware chunking?** Blind fixed-character splitting cuts rules and code examples in half. Splitting along Markdown headers keeps each chunk scoped to one topic.
- **Why dual indexing?** Dense embeddings capture semantic phrasing (*"store token in browser"*), while BM25 preserves exact technical tokens (*`JWT`*, *`localStorage`*, *`SSRF`*, *`LIKE`*, *`429`*).

### 2. Online Audit Pipeline (`backend/rag.py`)
```text
User Spec + Target Scale ("mvp" | "growth" | "high_scale")
   │
   ▼  Stage 1: Claim Extraction & Vague-Input Guardrail
3–6 Atomic Claims + Abstract Search Queries
   │
   ▼  Stage 2 (Parallel per claim):
      Qdrant Top 12 + BM25 Top 12 ──► Weighted RRF ──► Neural Reranker (Top 3)
   │
   ▼  Round-Robin Merge (Top 10 unique chunks labeled E1..E10)
   │
   ▼  Stage 3: Grounded JSON Synthesis + Python Citation Verifier
Verified Audit Report + Interactive Clause Map + RAG Trace
```

1. **Query Decomposition & Abstraction (`extract_claims`):** Embedding a 200-word design doc as one vector blurs multiple distinct problems together. Stage 1 extracts 3–6 discrete claims and strips app-specific nouns (*"Twilio"*, *"lab report"*) into domain-agnostic engineering terms (*"retry storm exponential backoff"*, *"SSRF"*). If `< 2` concrete decisions exist, it returns a **Needs More Detail** guardrail with clarifying questions instead of hallucinating bugs.
2. **Parallel Hybrid Search + Weighted RRF:** Batch-embeds all claim queries in one API call, queries Qdrant (Dense) and BM25 (Lexical) in parallel, and fuses both via **Weighted Reciprocal Rank Fusion** (`1.0 / (60 + rank)` Dense + `0.4 / (60 + rank)` BM25).
3. **Cross-Encoder Reranking:** Sends top RRF candidates to **`nvidia/nemotron-3.5-rerank-1b`**, scoring `(query, chunk)` pairs side-by-side (with automatic graceful fallback to RRF order if a security exploit chunk triggers upstream content-safety filtering).
4. **Deterministic Citation Verification:** The LLM outputs structured JSON citing labeled blocks (`E1..E10`). Python drops any ungrounded reference and attaches the exact `chunk_id`, `doc_title`, `section`, and `source_url` from disk.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend API** | Python 3.12, FastAPI, Pydantic, `asyncio`, `httpx` |
| **LLM & Retrieval** | NVIDIA NIM OpenAI-compatible API (`nemotron-3.5-lightning-30b-a3b`, `nemotron-3.5-embed-1b`, `nemotron-3.5-rerank-1b`) |
| **Search & Storage** | Qdrant (Cosine Dense Search) + `rank-bm25` (Lexical Search) |
| **Frontend** | React (Vite, JSX, plain CSS), custom WebGL domain-warped watercolor shader (`WatercolorBg.jsx`), animated 5×5 dot-matrix loader (`DotMatrixLoader.jsx`) |
| **Hosting** | Vercel (Frontend) + Render (Backend) |

---

## Project Structure

```text
blindspot/
├── backend/
│   ├── .env                 # NVIDIA_API_KEY (not committed)
│   ├── requirements.txt
│   ├── ingest.py            # Fetches OWASP/System Design/12-Factor docs -> chunks -> Qdrant + BM25
│   ├── rag.py               # Stage 1–3 Hybrid RAG + reranker + citation verifier
│   ├── main.py              # FastAPI endpoints (/health, /samples, /audit)
│   ├── eval.py              # Retrieval benchmark (Vector-Only vs Hybrid RRF vs Hybrid + Rerank)
│   └── data/                # Prebuilt bm25.pkl + qdrant_db/
└── frontend/
    ├── index.html
    └── src/
        ├── App.jsx          # App shell, Clause Map, Sticky Inspector, RAG Map, Checklist
        ├── index.css        # Translucent glassmorphic UI
        └── components/
            ├── WatercolorBg.jsx     # Native WebGL fBm watercolor shader
            └── DotMatrixLoader.jsx  # 5x5 animated sound-bar loader
```

---

## Local Setup

### 1. Backend
```bash
cd backend
python -m venv .venv
source .venv/Scripts/activate      # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
```

Create `backend/.env` with a free API key from [build.nvidia.com](https://build.nvidia.com):
```env
NVIDIA_API_KEY=nvapi-your-key-here
```

*(Optional — `backend/data/` is already pre-indexed, or re-run ingestion anytime):*
```bash
python ingest.py
```

Start the API server:
```bash
uvicorn main:app
```
Swagger docs available at `http://127.0.0.1:8000/docs`.

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`.

---

## Retrieval Evaluation (`eval.py`)

`backend/eval.py` benchmarks **Vector-Only Baseline**, **Hybrid RRF (no reranker)**, and **Hybrid + Nemotron Rerank** across 15 realistic architectural failure modes on **Hit@5**, **MRR@5**, and **Average Latency**:

```bash
cd backend
python eval.py
```
*(Note: Stop `uvicorn` before running `eval.py` locally so Qdrant's embedded disk lock is free.)*

---

## Design Trade-offs & Known Limitations

- **Design-time scope:** Audits architecture and system behavior described in text/diagrams; it does not inspect runtime APM metrics or scan full multi-file source repositories.
- **Upstream safety screening:** OWASP security cheat sheets occasionally include explicit exploit payloads (e.g., XSS bypass strings or `169.254.169.254` SSRF examples) that trigger NVIDIA NIM's content filter (`HTTP 422`). `ingest.py` isolates and skips only flagged chunks during batching, and `rag.py` falls back gracefully to RRF rankings during reranking so audits never crash.
- **Free-tier cold starts:** Render's free tier spins down after 15 minutes of inactivity (~45s cold start). Opening the frontend triggers a `/samples` request on mount to warm up the backend while the user reads or enters a spec.
