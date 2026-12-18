import asyncio
import atexit
import json
import math
import os
import pickle
import re
import time
from pathlib import Path

import httpx
from dotenv import load_dotenv
from openai import AsyncOpenAI
from qdrant_client import QdrantClient

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
load_dotenv(BASE_DIR / ".env")

API_KEY = os.getenv("NVIDIA_API_KEY", "")
BASE_URL = "https://integrate.api.nvidia.com/v1"
LLM_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b"
EMBED_MODEL = "nvidia/nemotron-3.5-embed-1b"
RERANK_URL = "https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-rerank-1b/reranking"
RERANK_MODEL = "nvidia/nemotron-3.5-rerank-1b"
COLLECTION = "blindspot_docs"

STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "before", "by", "for", "from",
    "has", "have", "in", "into", "is", "it", "its", "no", "not", "of", "on",
    "or", "that", "the", "their", "this", "to", "using", "via", "when", "with",
}

with (DATA_DIR / "bm25.pkl").open("rb") as f:
    _bm25_data = pickle.load(f)
BM25_INDEX = _bm25_data["bm25"]
ALL_CHUNKS = _bm25_data["chunks"]

QDRANT = QdrantClient(path=str(DATA_DIR / "qdrant_db"))
atexit.register(QDRANT.close)

AI = AsyncOpenAI(base_url=BASE_URL, api_key=API_KEY)
HTTP = httpx.AsyncClient(timeout=30.0)
RERANK_SEM = asyncio.Semaphore(2)


def tokenize(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9_.\-/]+", text.lower()) if t not in STOPWORDS]


def parse_json_response(raw: str) -> dict:
    cleaned = re.sub(r"<think>.*?</think>", "", raw, flags=re.DOTALL).strip()
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.DOTALL).strip()
    match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
    if not match:
        raise ValueError("Model did not return JSON")
    return json.loads(match.group(0))


async def chat_json(system_prompt: str, user_prompt: str) -> dict:
    kwargs = {
        "model": LLM_MODEL,
        "temperature": 0.1,
        "max_tokens": 4096,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if "nvidia.com" in BASE_URL:
        kwargs["extra_body"] = {"chat_template_kwargs": {"enable_thinking": False}}

    resp = await AI.chat.completions.create(**kwargs)
    raw = resp.choices[0].message.content or ""
    try:
        return parse_json_response(raw)
    except Exception:
        fix_kwargs = {
            **kwargs,
            "temperature": 0.0,
            "messages": [
                {"role": "system", "content": "Fix and return ONLY valid JSON matching the requested schema. No markdown."},
                {"role": "user", "content": raw},
            ],
        }
        fix = await AI.chat.completions.create(**fix_kwargs)
        return parse_json_response(fix.choices[0].message.content or "")


async def embed_query(query: str) -> list[float]:
    kwargs = {"model": EMBED_MODEL, "input": [query]}
    if "nvidia.com" in BASE_URL:
        kwargs["extra_body"] = {"input_type": "query", "truncate": "END"}
    resp = await AI.embeddings.create(**kwargs)
    return resp.data[0].embedding


async def rerank_passages(query: str, fused: list[dict], top_k: int) -> list[dict]:
    payload = {
        "model": RERANK_MODEL,
        "query": {"text": query},
        "passages": [{"text": c["text"][:1500]} for c in fused],
        "truncate": "END",
    }
    try:
        async with RERANK_SEM:
            r = await HTTP.post(
                RERANK_URL,
                headers={"Authorization": f"Bearer {API_KEY}", "Accept": "application/json"},
                json=payload,
            )
            if r.status_code == 429:
                await asyncio.sleep(0.8)
                r = await HTTP.post(
                    RERANK_URL,
                    headers={"Authorization": f"Bearer {API_KEY}", "Accept": "application/json"},
                    json=payload,
                )
        if r.status_code >= 400:
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:160]}")
        rankings = sorted(r.json().get("rankings", []), key=lambda x: x["logit"], reverse=True)
        top_results = []
        for item in rankings[:top_k]:
            c = dict(fused[item["index"]])
            logit = float(item["logit"])
            c["rerank_score"] = round(1.0 / (1.0 + math.exp(-logit)), 4)
            c["rrf_score"] = round(float(c["rrf_score"]), 4)
            top_results.append(c)
        return top_results
    except Exception as e:
        print(f"[RERANK FALLBACK] {e}")
        fallback = []
        for c in fused[:top_k]:
            item = dict(c)
            item["rerank_score"] = round(float(item["rrf_score"]), 4)
            item["rrf_score"] = round(float(item["rrf_score"]), 4)
            fallback.append(item)
        return fallback


async def extract_claims(spec: str, scale: str) -> dict:
    system = """You extract concrete architectural decisions from a technical design spec.
Return ONLY valid JSON with this exact shape:
{
  "is_sufficient": true,
  "claims": [
    {"claim": "short specific technical decision or mechanism", "query": "abstract architecture and security keywords only", "category": "security|scalability|reliability"}
  ],
  "clarifying_questions": []
}
Rules:
- Extract 3 to 7 distinct technical claims if the spec has concrete technical details (auth, DB, APIs, caching, queues, storage, retries, deployment, etc.).
- Split distinct mechanisms in the same sentence into separate claims.
- CRITICAL for "query": Strip business/domain nouns (e.g., no "Twilio", "lab report", "patient", "doctor", "ecommerce"). Use standard engineering terms like "SSRF server-side request forgery", "SQL injection parameterized queries", "retry storm exponential backoff", "synchronous IO blocking thread", "sensitive data logging redaction", "cache-aside database load".
- If the input is too vague/generic (e.g. just "build an ecommerce app" with < 2 concrete technical decisions), set "is_sufficient": false, "claims": [], and give 4 specific "clarifying_questions"."""

    user = f"Target scale: {scale}\n\nDesign spec:\n{spec}"
    return await chat_json(system, user)


async def retrieve_for_query(query: str, top_k: int = 4, mode: str = "hybrid_rerank") -> list[dict]:
    q_vec = await embed_query(query)
    dense_hits = QDRANT.query_points(collection_name=COLLECTION, query=q_vec, limit=15).points

    if mode == "vector_only":
        results = []
        for rank, pt in enumerate(dense_hits[:top_k], start=1):
            c = dict(pt.payload)
            c.update({"vector_rank": rank, "bm25_rank": None, "rrf_score": None, "rerank_score": round(float(pt.score), 4)})
            results.append(c)
        return results

    bm25_scores = BM25_INDEX.get_scores(tokenize(query))
    bm25_top_idx = sorted(range(len(bm25_scores)), key=lambda i: bm25_scores[i], reverse=True)[:15]

    candidates: dict[str, dict] = {}
    for rank, pt in enumerate(dense_hits, start=1):
        c = dict(pt.payload)
        cid = c["chunk_id"]
        c["vector_rank"] = rank
        c["bm25_rank"] = None
        c["rrf_score"] = 1.0 / (60 + rank)
        candidates[cid] = c

    for rank, idx in enumerate(bm25_top_idx, start=1):
        if bm25_scores[idx] <= 0:
            continue
        raw_c = ALL_CHUNKS[idx]
        cid = raw_c["chunk_id"]
        if cid not in candidates:
            candidates[cid] = {**raw_c, "vector_rank": None, "bm25_rank": rank, "rrf_score": 0.0}
        else:
            candidates[cid]["bm25_rank"] = rank
        candidates[cid]["rrf_score"] += 0.4 / (60 + rank)

    fused = sorted(candidates.values(), key=lambda x: x["rrf_score"], reverse=True)[:18]
    if not fused:
        return []
    if mode == "hybrid_rrf":
        for c in fused[:top_k]:
            c["rrf_score"] = round(float(c["rrf_score"]), 4)
            c["rerank_score"] = c["rrf_score"]
        return fused[:top_k]

    return await rerank_passages(query, fused, top_k)

async def audit_spec(spec: str, scale: str = "growth") -> dict:
    t0 = time.perf_counter()

    extracted = await extract_claims(spec, scale)
    claims = extracted.get("claims", [])
    if not extracted.get("is_sufficient", True) or len(claims) < 2:
        return {
            "status": "insufficient_detail",
            "summary": "Your spec needs a bit more technical detail before an accurate architecture audit can run.",
            "clarifying_questions": extracted.get("clarifying_questions") or [
                "How are users authenticated and where are tokens/sessions stored?",
                "What database(s) do you use and how are heavy queries or files handled?",
                "Are external API calls or background tasks synchronous or queued?",
                "How is the service deployed, scaled, and monitored?",
            ],
            "counts": {"critical": 0, "high": 0, "medium": 0},
            "findings": [],
            "trace": {"claims": claims, "evidence": [], "latency_ms": int((time.perf_counter() - t0) * 1000)},
        }

    per_claim_hits = await asyncio.gather(*(retrieve_for_query(c["query"], top_k=4) for c in claims))

    seen: set[str] = set()
    evidence: list[dict] = []
    max_len = max((len(h) for h in per_claim_hits), default=0)
    for rank_idx in range(max_len):
        for c_obj, hits in zip(claims, per_claim_hits):
            if rank_idx < len(hits):
                h = hits[rank_idx]
                if h["chunk_id"] not in seen:
                    seen.add(h["chunk_id"])
                    h["matched_claim"] = c_obj["claim"]
                    evidence.append(h)
    evidence = evidence[:14]

    ref_map = {f"E{i}": e for i, e in enumerate(evidence, start=1)}
    evidence_block = "\n\n".join(
        f"--- REF: {ref_id} | SOURCE: {e['doc_title']} ({e['section']}) ---\n{e['text']}"
        for ref_id, e in ref_map.items()
    )

    audit_system = """You are a pragmatic Principal Software Engineer reviewing a system design doc.
Use ONLY the provided reference blocks to flag real security, scalability, and reliability flaws.
Respect the target scale (e.g., don't demand Kafka/multi-region sharding for an MVP unless a concrete failure risk exists).

Return ONLY valid JSON matching this schema:
{
  "summary": "2-sentence executive summary of the biggest risks in this design",
  "findings": [
    {
      "title": "Short crisp issue title",
      "severity": "critical|high|medium",
      "category": "security|scalability|reliability",
      "claim": "The exact part of the user's design being flagged",
      "issue": "Why this breaks or creates risk in production",
      "fix": "Concrete, practical engineering fix tailored to their scale",
      "ref_id": "EXACT REF ID like E1, E2 from the block that supports this finding",
      "quote": "Short verbatim phrase from that exact REF block"
    }
  ]
}
Rules:
- Every finding MUST cite the exact REF ID (e.g., E1, E2) whose text matches your quote. Never mix up REF IDs.
- NEVER write "REF E1" or chunk IDs inside summary, issue, or fix text—refer to standards by name (e.g., "OWASP Logging Cheat Sheet").
- Only report genuine issues grounded in the evidence (usually 3 to 8 findings). Order critical -> high -> medium."""

    audit_user = f"Target scale: {scale}\n\nDesign spec:\n{spec}\n\nReference Standards:\n{evidence_block}"
    raw_report = await chat_json(audit_system, audit_user)

    verified_findings = []
    counts = {"critical": 0, "high": 0, "medium": 0}
    for f in raw_report.get("findings", []):
        ref_id = str(f.get("ref_id", "")).replace("REF:", "").strip().upper()
        if ref_id not in ref_map:
            continue
        src = ref_map[ref_id]
        sev = f.get("severity", "medium").lower()
        if sev not in counts:
            sev = "medium"
        counts[sev] += 1
        verified_findings.append({
            "title": f.get("title", "Architecture Risk"),
            "severity": sev,
            "category": f.get("category", src["category"]).lower(),
            "claim": f.get("claim", ""),
            "issue": f.get("issue", ""),
            "fix": f.get("fix", ""),
            "quote": f.get("quote", ""),
            "citation": {
                "chunk_id": src["chunk_id"],
                "doc_title": src["doc_title"],
                "section": src["section"],
                "source": src["source"],
                "source_url": src["source_url"],
                "rerank_score": src["rerank_score"],
            },
        })

    return {
        "status": "ok",
        "summary": raw_report.get("summary", ""),
        "clarifying_questions": [],
        "counts": counts,
        "findings": verified_findings,
        "trace": {
            "claims": claims,
            "evidence": [
                {
                    "chunk_id": e["chunk_id"],
                    "doc_title": e["doc_title"],
                    "section": e["section"],
                    "source_url": e["source_url"],
                    "matched_claim": e.get("matched_claim", ""),
                    "vector_rank": e["vector_rank"],
                    "bm25_rank": e["bm25_rank"],
                    "rrf_score": e["rrf_score"],
                    "rerank_score": e["rerank_score"],
                }
                for e in evidence
            ],
            "latency_ms": int((time.perf_counter() - t0) * 1000),
        },
    }