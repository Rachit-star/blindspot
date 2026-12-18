import asyncio
import time
from rag import QDRANT, retrieve_for_query

BENCHMARK = [
    {"query": "store JWT authentication token in browser localStorage XSS risk", "expected": ["Session Management", "HTML5 Security", "REST Security"]},
    {"query": "Idempotency-Key payment gateway retry loop duplicate charges", "expected": ["Business Logic", "Webhook Security", "Third Party Payment"]},
    {"query": "asynchronous message queues decoupling slow background PDF email tasks", "expected": ["Asynchronism", "Message queue", "Queue", "Event-Driven", "Pub/Sub"]},
    {"query": "cache-aside read-through caching Redis in front of SQL database", "expected": ["Cache", "Caching", "Web Cache"]},
    {"query": "B2B invoice endpoint GET /api/invoices?id=1042 missing authorization check IDOR", "expected": ["Authorization", "Insecure Direct Object Reference"]},
    {"query": "save uploaded user PDFs using original filename directly to web server uploads folder", "expected": ["File Upload"]},
    {"query": "hash user passwords with plain SHA-256 and allow unlimited login attempts", "expected": ["Password Storage", "Authentication", "Credential Stuffing"]},
    {"query": "API gateway aggregation reducing chatty client calls and N+1 database queries", "expected": ["API Gateway", "GraphQL", "Reverse Proxy", "Microservices"]},
    {"query": "hardcode database connection string and secret keys inside config.py", "expected": ["12-Factor: Config", "Secrets Management"]},
    {"query": "store user session state inside in-memory Python dictionary on stateless server", "expected": ["12-Factor: Processes", "Session Management"]},
    {"query": "write application logs to local debug.log file inside Docker container", "expected": ["12-Factor: Logs", "Logging"]},
    {"query": "rate limiting throttling and circuit breaker to prevent cascading downstream failure", "expected": ["Rate Limit", "Circuit Breaker", "Denial of Service", "Throttling"]},
    {"query": "SSRF fetch external URLs supplied by users on backend for link previews", "expected": ["Server Side Request Forgery"]},
    {"query": "build SQL queries using string concatenation with user search input LIKE", "expected": ["SQL Injection", "Query Parameterization"]},
    {"query": "database sharding partitioning and read replicas for scaling heavy SQL load", "expected": ["Sharding", "Partition", "Replication", "Read Replica", "Federation"]},
]


async def evaluate_mode(mode: str) -> dict:
    hits, mrr_sum = 0, 0.0
    misses = []
    t0 = time.perf_counter()

    for idx, case in enumerate(BENCHMARK, start=1):
        results = await retrieve_for_query(case["query"], top_k=5, mode=mode)
        titles = [r["doc_title"] for r in results]

        matched_rank = None
        for rank, title in enumerate(titles, start=1):
            if any(exp.lower() in title.lower() for exp in case["expected"]):
                matched_rank = rank
                break

        if matched_rank is not None:
            hits += 1
            mrr_sum += 1.0 / matched_rank
        else:
            misses.append((idx, case["query"][:45], titles[:3]))

    elapsed = time.perf_counter() - t0
    n = len(BENCHMARK)
    return {
        "mode": mode,
        "hit_at_5": round(hits / n * 100, 1),
        "mrr_at_5": round(mrr_sum / n, 3),
        "avg_ms": int((elapsed / n) * 1000),
        "misses": misses,
    }


async def main():
    try:
        results = [
            await evaluate_mode("vector_only"),
            await evaluate_mode("hybrid_rrf"),
            await evaluate_mode("hybrid_rerank"),
        ]
        print(f"\n{'Pipeline Mode':<22} | {'Hit@5':<8} | {'MRR@5':<8} | {'Avg Latency'}")
        print("-" * 58)
        for res in results:
            print(f"{res['mode']:<22} | {res['hit_at_5']:>5}%   | {res['mrr_at_5']:<8} | {res['avg_ms']} ms")

        print("\n--- Missed Cases Breakdown ---")
        for res in results:
            print(f"\n[{res['mode']}] ({len(res['misses'])} misses):")
            for idx, q, top3 in res["misses"]:
                print(f"  #{idx} '{q}...' -> got {top3}")
    finally:
        QDRANT.close()


if __name__ == "__main__":
    asyncio.run(main())