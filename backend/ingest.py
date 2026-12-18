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
    "xss_filter_evasion",
)

SCALABILITY_GUIDES = [
    (
        "sdesign/primer.md",
        "https://raw.githubusercontent.com/donnemartin/system-design-primer/master/README.md",
        {
            "source": "System Design Primer",
            "category": "scalability",
            "doc_title": "System Design Primer",
            "source_url": "https://github.com/donnemartin/system-design-primer",
        },
    ),
    (
        "sdesign/guide.md",
        "https://raw.githubusercontent.com/karanpratapsingh/system-design/main/README.md",
        {
            "source": "System Design Guide",
            "category": "scalability",
            "doc_title": "System Design Guide",
            "source_url": "https://github.com/karanpratapsingh/system-design",
        },
    ),
]

TWELVE_FACTOR_SLUGS = [
    "codebase", "dependencies", "config", "backing-services",
    "build-release-run", "processes", "port-binding", "concurrency",
    "disposability", "dev-prod-parity", "logs", "admin-processes",
]


def slugify_anchor(header: str) -> str:
    s = re.sub(r"[^\w\s-]", "", header.lower()).strip()
    return re.sub(r"[\s]+", "-", s)


def chunk_markdown(raw_md: str, meta: dict, rel_path: str, add_anchor: bool = False) -> list[dict]:
    text = re.sub(r"^---\s*\n.*?\n---\s*\n", "", raw_md, count=1, flags=re.DOTALL)
    text = re.sub(r"!\[.*?\]\(.*?\)", "", text)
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
    if buf and len(" ".join(buf).split()) >= 25:
        sections.append((header, "\n".join(buf).strip()))

    chunks = []
    for sec_title, body in sections:
        words = body.split()
        parts = [body] if len(words) <= 400 else [
            " ".join(words[i : i + 400]) for i in range(0, len(words), 360)
        ]
        url = f"{meta['source_url']}#{slugify_anchor(sec_title)}" if add_anchor else meta["source_url"]
        for idx, part in enumerate(parts):
            cid = hashlib.md5(f"{rel_path}::{sec_title}::{idx}".encode()).hexdigest()[:12]
            chunks.append({
                "chunk_id": cid,
                "section": sec_title,
                "source": meta["source"],
                "category": meta["category"],
                "doc_title": f"{meta['doc_title']}: {sec_title}" if add_anchor else meta["doc_title"],
                "source_url": url,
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
        # 1. OWASP (Security)
        owasp_items = http.get("https://api.github.com/repos/OWASP/CheatSheetSeries/contents/cheatsheets").json()
        owasp_paths = [
            item["path"] for item in owasp_items
            if item["name"].endswith(".md") and not any(s in item["name"].lower() for s in OWASP_SKIP)
        ]
        owasp_count = 0
        for path in owasp_paths:
            r = http.get(f"https://raw.githubusercontent.com/OWASP/CheatSheetSeries/master/{path}")
            if r.status_code == 200:
                stem = PurePosixPath(path).stem
                meta = {
                    "source": "OWASP",
                    "category": "security",
                    "doc_title": f"OWASP: {stem.replace('_', ' ')}",
                    "source_url": f"https://cheatsheetseries.owasp.org/cheatsheets/{stem}.html",
                }
                c = chunk_markdown(r.text, meta, f"owasp/{path}")
                all_chunks.extend(c)
                owasp_count += len(c)
        print(f"[owasp] {owasp_count} chunks from {len(owasp_paths)} docs")

        # 2. System Design Primer + System Design Guide (Scalability)
        sd_count = 0
        for rel_path, raw_url, meta in SCALABILITY_GUIDES:
            r = http.get(raw_url)
            if r.status_code == 200:
                c = chunk_markdown(r.text, meta, rel_path, add_anchor=True)
                all_chunks.extend(c)
                sd_count += len(c)
            else:
                print(f"[WARN] {raw_url} returned {r.status_code}")
        print(f"[scalability] {sd_count} chunks from System Design guides")

        # 3. Twelve-Factor App (Reliability)
        tf_count = 0
        for slug in TWELVE_FACTOR_SLUGS:
            path = f"content/en/{slug}.md"
            r = http.get(f"https://raw.githubusercontent.com/heroku/12factor/main/{path}")
            if r.status_code == 200:
                meta = {
                    "source": "Twelve-Factor App",
                    "category": "reliability",
                    "doc_title": f"12-Factor: {slug.replace('-', ' ').title()}",
                    "source_url": f"https://12factor.net/{slug}",
                }
                c = chunk_markdown(r.text, meta, f"12factor/{path}")
                all_chunks.extend(c)
                tf_count += len(c)
        print(f"[12factor] {tf_count} chunks from 12 docs")

    print(f"Total: {len(all_chunks)} chunks. Indexing into Qdrant...")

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
            pairs = []
            for c in batch:
                try:
                    pairs.append((c, embed_texts(ai, [c["text"]])[0]))
                except (UnprocessableEntityError, BadRequestError):
                    print(f"  [SKIP] Safety blocked: {c['doc_title']} ({c['section']})")

        if pairs:
            points = [
                PointStruct(id=str(uuid.uuid5(uuid.NAMESPACE_DNS, c["chunk_id"])), vector=v, payload=c)
                for c, v in pairs
            ]
            qdrant.upsert(COLLECTION, points=points)
            indexed_chunks.extend(c for c, _ in pairs)
        print(f"  Indexed {min(i + 32, len(all_chunks))}/{len(all_chunks)}")

    qdrant.close()

    bm25 = BM25Okapi([tokenize(c["text"]) for c in indexed_chunks])
    with (DATA_DIR / "bm25.pkl").open("wb") as f:
        pickle.dump({"bm25": bm25, "chunks": indexed_chunks}, f)

    print(f"Ingestion complete! {len(indexed_chunks)} chunks ready.")


if __name__ == "__main__":
    main()