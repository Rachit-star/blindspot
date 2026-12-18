from typing import Literal
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from rag import audit_spec

app = FastAPI(title="BlindSpot API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

SAMPLES = [
    {
        "id": "fintech-checkout",
        "label": "Flawed FinTech Checkout",
        "scale": "growth",
        "spec": (
            "Users log in with username/password and receive a JWT signed with HS256 using a hardcoded secret in config.py. "
            "The frontend stores the JWT in localStorage for convenience. During checkout, the POST /api/checkout endpoint "
            "synchronously calls Stripe, generates a 4-page PDF invoice on the web server, and emails it before returning 200 OK. "
            "If the payment gateway times out, our API immediately retries 5 times in a tight loop. "
            "All product catalog queries hit Postgres directly with SELECT * and no caching layer."
        ),
    },
    {
        "id": "leaky-saas-upload",
        "label": "Leaky Multi-Tenant SaaS",
        "scale": "mvp",
        "spec": (
            "We are building a B2B document portal. Users upload PDFs and images via POST /upload, and our Express API saves them "
            "to the local container filesystem under /uploads/{filename} using the original uploaded filename, then serves them directly. "
            "When a user views an invoice, the URL is GET /api/invoices?id=1042 without checking if the invoice belongs to their org. "
            "Passwords are hashed with SHA-256 and we allow unlimited login attempts. Application logs and DB connection strings "
            "are written to a local debug.log file inside the container."
        ),
    },
    {
        "id": "chatty-analytics",
        "label": "Chatty Microservices",
        "scale": "high_scale",
        "spec": (
            "Our mobile dashboard loads by making 25 separate REST calls to 4 backend microservices, which each execute N+1 queries "
            "against a single shared monolithic SQL database. We store user session state in an in-memory Python dictionary on each "
            "API instance. When traffic spikes, every downstream service has a 30-second timeout and no circuit breaker or rate limiter. "
            "Deployments happen by SSHing into the EC2 box and running git pull."
        ),
    },
]


class AuditRequest(BaseModel):
    spec: str = Field(..., min_length=10, max_length=12000)
    scale: Literal["mvp", "growth", "high_scale"] = "growth"


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/samples")
def get_samples():
    return {"samples": SAMPLES}


@app.post("/audit")
async def run_audit(req: AuditRequest):
    try:
        return await audit_spec(req.spec.strip(), req.scale)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))