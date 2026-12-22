#!/usr/bin/env python3
"""Fetch live posted nonprofit-eligible federal grant opportunities from Grants.gov API."""
import argparse
import json
import os
import urllib.request
from datetime import datetime, timezone

API_URL = "https://api.grants.gov/v1/api/search2"


def fetch_page(start_record: int, rows: int = 100):
    payload = json.dumps({
        "rows": rows,
        "startRecordNum": start_record,
        "oppStatuses": "posted",
        "eligibilities": "12|13",
    }).encode("utf-8")
    req = urllib.request.Request(
        API_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "User-Agent": "Funder990-DataSync/1.0 (+https://slava-nad.github.io/funder990/)",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def parse_date(d: str) -> str:
    if not d:
        return ""
    try:
        return datetime.strptime(d.strip(), "%m/%d/%Y").strftime("%Y-%m-%d")
    except Exception:
        return d.strip()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="data/grants_gov.json")
    args = parser.parse_args()

    all_hits = []
    start = 0
    rows = 100
    total_hits = None
    while start < 500:
        res = fetch_page(start, rows)
        data = res.get("data", {})
        if total_hits is None:
            total_hits = int(data.get("hitCount", 0))
        hits = data.get("oppHits", [])
        if not hits:
            break
        all_hits.extend(hits)
        start += len(hits)
        if start >= total_hits:
            break

    seen = set()
    cleaned = []
    for h in all_hits:
        oid = str(h.get("id", "")).strip()
        if not oid or oid in seen:
            continue
        seen.add(oid)
        cleaned.append({
            "id": oid,
            "num": (h.get("number") or "").strip(),
            "title": (h.get("title") or "").strip(),
            "agency": (h.get("agency") or h.get("agencyCode") or "").strip(),
            "agency_code": (h.get("agencyCode") or "").strip(),
            "open": parse_date(h.get("openDate") or ""),
            "close": parse_date(h.get("closeDate") or ""),
            "status": (h.get("oppStatus") or "posted").strip(),
            "cfda": (h.get("cfdaList") or [])[:5],
            "url": f"https://www.grants.gov/search-results-detail/{oid}",
        })

    cleaned.sort(key=lambda x: (x["close"] == "", x["close"] or "9999-99-99", x["title"]))

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    out = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Grants.gov Official Search2 API (oppStatuses=posted, eligibilities=12|13)",
        "total_matching": total_hits or len(cleaned),
        "count": len(cleaned),
        "opportunities": cleaned,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"Saved {len(cleaned)} Grants.gov opportunities to {args.out}")


if __name__ == "__main__":
    main()
