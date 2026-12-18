import hashlib
import os
import pickle
import re
import time
import uuid
from pathlib import Path, PurePosixPath

import httpx
from dotenv import load_dotenv
from openai import BadRequestError, OpenAI, UnprocessableEntityError
from qdrant_client import QdrantClient
from qdrant_client.models import Distance, PointStruct, VectorParams
from rank_bm25 import BM25Okapi

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
load_dotenv(BASE_DIR / ".env")

API_KEY = os.getenv("NVIDIA_API_KEY", "")
BASE_URL = "https://integrate.api.nvidia.com/v1"
EMBED_MODEL = "nvidia/nemotron-3.5-embed-1b"
COLLECTION = "blindspot_docs"

OWASP_SKIP = (
    "_for_java", "_for_php", "_for_python", "_in_python", "_dotnet", "_ruby",
    "laravel", "django", "spring", "nodejs", "android", "ios", "mobile",
    "swift", "c-based", "c_based", "kubernetes", "docker", "rails", "jaas",
)

MSFT_PATHS = [
    "docs/antipatterns/busy-database/index.md",
    "docs/antipatterns/busy-front-end/index.md",
    "docs/antipatterns/chatty-io/index.md",
    "docs/antipatterns/extraneous-fetching/index.md",
    "docs/antipatterns/monolithic-persistence/index.md",
    "docs/antipatterns/no-caching/index.md",
    "docs/antipatterns/retry-storm/index.md",
    "docs/antipatterns/synchronous-io/index.md",
    "docs/patterns/async-request-reply.md",
    "docs/patterns/backends-for-frontends.md",
    "docs/patterns/bulkhead.md",
    "docs/patterns/cache-aside.md",
    "docs/patterns/circuit-breaker.md",
    "docs/patterns/competing-consumers.md",
    "docs/patterns/cqrs.md",
    "docs/patterns/gateway-aggregation.md",
    "docs/patterns/gateway-offloading.md",
    "docs/patterns/publisher-subscriber.md",
    "docs/patterns/queue-based-load-leveling.md",
    "docs/patterns/rate-limiting.md",
    "docs/patterns/retry.md",
    "docs/patterns/saga.md",
    "docs/patterns/sharding.md",
    "docs/patterns/throttling.md",
    "docs/best-practices/api-design.md",
    "docs/best-practices/caching.md",
    "docs/best-practices/monitoring.md",
    "docs/best-practices/transient-faults.md",
]

TWELVE_FACTOR_SLUGS = [
    "codebase", "dependencies", "config", "backing-services",
    "build-release-run", "processes", "port-binding", "concurrency",
    "disposability", "dev-prod-parity", "logs", "admin-processes",
]


def get_doc_meta(repo_name: str, path: str) -> dict:
    p = PurePosixPath(path)
    if repo_name == "owasp":
        return {
            "source": "OWASP",
            "category": "security",
            "doc_title": f"OWASP: {p.stem.replace('_', ' ')}",
            "source_url": f"https://cheatsheetseries.owasp.org/cheatsheets/{p.stem}.html",
        }
    if repo_name == "msft":
        if "antipatterns/" in path:
            slug = p.parent.name
            return {
                "source": "Microsoft Architecture",
                "category": "scalability",
                "doc_title": f"Antipattern: {slug.replace('-', ' ').title()}",
                "source_url": f"https://learn.microsoft.com/en-us/azure/architecture/antipatterns/{slug}/",
            }
        section, slug = p.parent.name, p.stem
        return {
            "source": "Microsoft Architecture",
            "category": "reliability" if section == "best-practices" else "scalability",
            "doc_title": f"{section.title()}: {slug.replace('-', ' ').title()}",
            "source_url": f"https://learn.microsoft.com/en-us/azure/architecture/{section}/{slug}",
        }
    slug = p.stem
    return {
        "source": "Twelve-Factor App",
        "category": "reliability",
        "doc_title": f"12-Factor: {slug.replace('-', ' ').title()}",
        "source_url": f"https://12factor.net/{slug}",
    }


def chunk_markdown(raw_md: str, meta: dict, rel_path: str) -> list[dict]:
    text = re.sub(r"^---\s*\n.*?\n---\s*\n", "", raw_md, count=1, flags=re.DOTALL)
    text = re.sub(r"\[!INCLUDE.*?\]|<!--.*?-->", "", text, flags=re.IGNORECASE | re.DOTALL).strip()

    sections, header, buf, in_code = [], meta["doc_title"], [], False
    for line in text.splitlines():
        if line.strip().startswith("```"):
            in_code = not in_code
        if not in_code and re.match(r"^#{1,3}\s+", line):
            if buf and len(" ".join(buf).split()) >= 40:
                sections.append((header, "\n".join(buf).strip()))
                buf = []
            header = re.sub(r"^#{1,3}\s+", "", line).strip()
        else:
            buf.append(line)
    if buf:
        sections.append((header, "\n".join(buf).strip()))

    chunks = []
    for sec_title, body in sections:
        words = body.split()
        parts = [body] if len(words) <= 400 else [
            " ".join(words[i : i + 400]) for i in range(0, len(words), 360)
        ]
        for idx, part in enumerate(parts):
            cid = hashlib.md5(f"{rel_path}::{sec_title}::{idx}".encode()).hexdigest()[:12]
            chunks.append({
                "chunk_id": cid,
                "section": sec_title,
                **meta,
                "text": f"[{meta['doc_title']} | {sec_title}]\n{part}",
            })
    return chunks


def tokenize(text: str) -> list[str]:
    return re.findall(r"[a-z0-9_.\-/]+", text.lower())


def embed_texts(ai: OpenAI, texts: list[str]) -> list[list[float]]:
    kwargs = {"model": EMBED_MODEL, "input": texts}
    if "nvidia.com" in BASE_URL:
        kwargs["extra_body"] = {"input_type": "passage", "truncate": "END"}
    for attempt in range(3):
        try:
            return [d.embedding for d in ai.embeddings.create(**kwargs).data]
        except (UnprocessableEntityError, BadRequestError):
            raise
        except Exception:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)
    return []


def main():
    if not API_KEY or "PASTE-YOUR-KEY" in API_KEY:
        raise ValueError("Put your real NVIDIA_API_KEY inside backend/.env first!")

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    all_chunks = []

    with httpx.Client(timeout=30.0, follow_redirects=True) as http:
        owasp_items = http.get("https://api.github.com/repos/OWASP/CheatSheetSeries/contents/cheatsheets").json()
        owasp_paths = [
            item["path"] for item in owasp_items
            if item["name"].endswith(".md") and not any(s in item["name"].lower() for s in OWASP_SKIP)
        ]
        print(f"[owasp] Fetching {len(owasp_paths)} docs...")
        for path in owasp_paths:
            r = http.get(f"https://raw.githubusercontent.com/OWASP/CheatSheetSeries/master/{path}")
            if r.status_code == 200:
                all_chunks.extend(chunk_markdown(r.text, get_doc_meta("owasp", path), f"owasp/{path}"))

        print(f"[msft] Fetching {len(MSFT_PATHS)} docs...")
        for path in MSFT_PATHS:
            r = http.get(f"https://raw.githubusercontent.com/MicrosoftDocs/architecture-center/main/{path}")
            if r.status_code == 200:
                all_chunks.extend(chunk_markdown(r.text, get_doc_meta("msft", path), f"msft/{path}"))

        print(f"[12factor] Fetching {len(TWELVE_FACTOR_SLUGS)} docs...")
        for slug in TWELVE_FACTOR_SLUGS:
            path = f"content/en/{slug}.md"
            r = http.get(f"https://raw.githubusercontent.com/heroku/12factor/main/{path}")
            if r.status_code == 200:
                all_chunks.extend(chunk_markdown(r.text, get_doc_meta("12factor", path), f"12factor/{path}"))

    print(f"Created {len(all_chunks)} chunks. Indexing into Qdrant...")

    ai = OpenAI(base_url=BASE_URL, api_key=API_KEY)
    qdrant = QdrantClient(path=str(DATA_DIR / "qdrant_db"))
    dim = len(embed_texts(ai, [all_chunks[0]["text"]])[0])

    if qdrant.collection_exists(COLLECTION):
        qdrant.delete_collection(COLLECTION)
    qdrant.create_collection(COLLECTION, vectors_config=VectorParams(size=dim, distance=Distance.COSINE))

    indexed_chunks = []
    for i in range(0, len(all_chunks), 32):
        batch = all_chunks[i : i + 32]
        try:
            vecs = embed_texts(ai, [c["text"] for c in batch])
            pairs = list(zip(batch, vecs))
        except (UnprocessableEntityError, BadRequestError):
            # Fallback: embed one-by-one and skip any payload-blocked chunk
            pairs = []
            for c in batch:
                try:
                    pairs.append((c, embed_texts(ai, [c["text"]])[0]))
                except (UnprocessableEntityError, BadRequestError):
                    print(f"  [SKIP] Safety filter blocked: {c['doc_title']} ({c['section']})")

        if pairs:
            points = [
                PointStruct(id=str(uuid.uuid5(uuid.NAMESPACE_DNS, c["chunk_id"])), vector=v, payload=c)
                for c, v in pairs
            ]
            qdrant.upsert(COLLECTION, points=points)
            indexed_chunks.extend(c for c, _ in pairs)
        print(f"  Indexed {min(i + 32, len(all_chunks))}/{len(all_chunks)}")

    bm25 = BM25Okapi([tokenize(c["text"]) for c in indexed_chunks])
    with (DATA_DIR / "bm25.pkl").open("wb") as f:
        pickle.dump({"bm25": bm25, "chunks": indexed_chunks}, f)

    print(f"Ingestion complete! {len(indexed_chunks)} chunks ready in Qdrant + BM25.")


if __name__ == "__main__":
    main()