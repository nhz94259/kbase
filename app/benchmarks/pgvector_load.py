"""Open-loop KBase recall acceptance with real uploaded service manuals."""

from __future__ import annotations

import argparse
import asyncio
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import time

import httpx
import psycopg

from mixed_load import API, WORKSPACE, latency, make_document, response_data


def private_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2))
    path.chmod(0o600)


def owner(client):
    password = os.environ["KBASE_LOAD_PASSWORD"]
    token = response_data(client.post(f"{API}/auth/login", json={"account": "admin", "password": password}))["access_token"]
    return {"Authorization": f"Bearer {token}"}


def prepare(args, output):
    """Create distinct libraries and ingest the same real fixture through HTTP."""
    dsn = os.environ["WORKSPACE_DATABASE_URL"]
    state_path = output / "fixture.private.json"
    with httpx.Client(base_url=args.base_url, timeout=60, limits=httpx.Limits(max_connections=32)) as client:
        headers = owner(client)
        if state_path.exists():
            state = json.loads(state_path.read_text())
        else:
            team = response_data(client.post(f"{WORKSPACE}/teams", headers=headers, json={"name": f"pgvector acceptance {time.time_ns()}"}))["id"]
            team_path = f"{WORKSPACE}/teams/{team}"
            libraries = [
                response_data(client.post(f"{team_path}/libraries", headers=headers, json={"name": name}))["id"]
                for name in ("1000-document corpus", "independent retrieval group")
            ]
            token = response_data(client.post(f"{team_path}/libraries/{libraries[0]}/tokens", headers=headers, json={"name": "pgvector load", "expires_in_days": 30}))
            state = {"team": team, "library": libraries[0], "other_library": libraries[1], "token": token["token"], "token_id": token["id"]}
            private_json(state_path, state)
        headers["X-Knowledge-Workspace-Team"] = state["team"]
        manifest_path = output / "documents.jsonl"
        existing = {}
        if manifest_path.exists():
            for line in manifest_path.read_text().splitlines():
                row = json.loads(line)
                existing[row["library"], row["index"]] = row
        jobs = [(state["library"], i) for i in range(1, args.documents + 1)]
        # The second group deliberately contains the same first ten manuals.
        jobs.extend((state["other_library"], i) for i in range(1, 11))

        def upload(job):
            library, index = job
            name, body = make_document(index)
            result = response_data(client.post(f"{API}/datasets/{library}/documents", headers=headers, files={"file": (name, body)}))
            return {"index": index, "name": name, "library": library, "id": result[0]["id"], "bytes": len(body)}

        started = time.monotonic()
        pending = [job for job in jobs if job not in existing]
        with ThreadPoolExecutor(max_workers=args.upload_concurrency) as pool, manifest_path.open("a") as stream:
            for row in pool.map(upload, pending):
                stream.write(json.dumps(row, ensure_ascii=False) + "\n")
                stream.flush()
                existing[row["library"], row["index"]] = row
                if len(existing) % 100 == 0:
                    print("uploaded", len(existing), flush=True)
        print("all uploads:", len(existing), "seconds", round(time.monotonic()-started, 3), flush=True)
        while time.monotonic()-started < args.index_timeout:
            with psycopg.connect(dsn) as conn:
                rows = conn.execute(
                    """SELECT library_id,count(*),count(*) FILTER (WHERE ingestion_status='COMPLETED' AND published_revision=revision),
                    count(*) FILTER (WHERE ingestion_status='FAILED'),coalesce(sum(chunk_count),0)
                    FROM documents WHERE library_id=ANY(%s) GROUP BY library_id ORDER BY library_id""",
                    ([state["library"], state["other_library"]],),
                ).fetchall()
            counts = {row[0]: {"documents": row[1], "published": row[2], "failed": row[3], "chunks": row[4]} for row in rows}
            print("index", counts, flush=True)
            if any(row["failed"] for row in counts.values()):
                raise RuntimeError("document indexing failed")
            if sum(row["published"] for row in counts.values()) == len(jobs):
                result = {"libraries": counts, "uploaded": len(jobs), "seconds": round(time.monotonic()-started, 3)}
                (output/"index-result.json").write_text(json.dumps(result, indent=2))
                return
            time.sleep(10)
        raise RuntimeError("indexing did not finish before deadline")


def cases(output, state):
    rows = [json.loads(line) for line in (output/"documents.jsonl").read_text().splitlines()]
    return [
        {"query": f"KB-{row['index']:04d} 型设备服务编号 {row['index'] + 32000} 的售后申请需要哪些材料？",
         "document_id": row["id"], "index": row["index"]}
        for row in rows if row["library"] == state["library"]
    ]


async def evaluate(args, output, quality_only=False):
    state = json.loads((output/"fixture.private.json").read_text())
    corpus = cases(output, state)
    if not corpus:
        raise RuntimeError("prepare and publish the corpus first")
    if quality_only:
        # Spread the predetermined samples across the entire corpus.
        count = min(20, len(corpus))
        selected = [corpus[i*len(corpus)//count] for i in range(count)]
    else:
        count = round(args.qps*args.duration)
        # Deterministic sweep over distinct IDs, not a hot repeated query.
        selected = [corpus[(i*37) % len(corpus)] for i in range(count)]
    records = []
    endpoint = f"{WORKSPACE}/teams/{state['team']}/query"
    headers = {"Authorization": f"Bearer {state['token']}"}
    async with httpx.AsyncClient(base_url=args.base_url, timeout=args.timeout,
                                 limits=httpx.Limits(max_connections=max(16, round(args.qps*args.timeout)+5))) as client:
        denied = await client.post(endpoint, headers=headers, json={"dataset_ids": [state["other_library"]], "query": selected[0]["query"]})
        if denied.status_code != 403:
            raise RuntimeError("the library token accessed another vector group")
        started = time.monotonic()

        async def send(case, due):
            now = time.monotonic()
            row = {"index": case["index"], "dispatch_s": now-started, "schedule_lag_s": max(now-due, 0), "success": False}
            try:
                response = await client.post(endpoint, headers=headers,
                    json={"dataset_ids": [state["library"]], "query": case["query"], "top_k": 5})
                row["http_status"] = response.status_code
                packet = response.json()
                if response.status_code == 200 and packet.get("code") == 0:
                    hits = packet["data"]["results"]
                    row["scope_ok"] = all(hit["library_id"] == state["library"] for hit in hits)
                    row["rank"] = next((rank for rank, hit in enumerate(hits, 1) if hit["document_id"] == case["document_id"]), None)
                    row["success"] = bool(hits) and row["scope_ok"]
                else:
                    row["error"] = packet.get("message", "request failed")
            except (httpx.HTTPError, ValueError) as error:
                row["error"] = type(error).__name__
            finally:
                ended = time.monotonic()
                row["seconds"] = ended-now
                row["completed_s"] = ended-started
                records.append(row)

        tasks = []
        for i, case in enumerate(selected):
            if quality_only:
                await send(case, time.monotonic())
            else:
                due = started+i/args.qps
                await asyncio.sleep(max(0, due-time.monotonic()))
                tasks.append(asyncio.create_task(send(case, due)))
        await asyncio.gather(*tasks)
        elapsed = time.monotonic()-started
    ok = [row for row in records if row["success"]]
    errors = Counter(str(row.get("http_status", row.get("error", "failed"))) for row in records if not row["success"])
    completed_during_offer = sum(row["success"] and row["completed_s"] <= args.duration for row in records)
    result = {
        "phase": "quality" if quality_only else "open-loop",
        "target_qps": None if quality_only else args.qps,
        "offered_duration_s": None if quality_only else args.duration,
        "requests": len(records),
        "success": len(ok),
        "success_rate": len(ok)/len(records),
        "scope_ok": all(row.get("scope_ok", True) for row in records),
        "elapsed_s": elapsed,
        "successful_completion_qps": len(ok)/elapsed,
        "successful_during_offer_qps": None if quality_only else completed_during_offer/args.duration,
        "success_latency": latency([row["seconds"] for row in ok]),
        "all_latency": latency([row["seconds"] for row in records]),
        "schedule_lag": latency([row["schedule_lag_s"] for row in records]),
        "top1": sum(row["rank"] == 1 for row in ok),
        "top5": sum(row["rank"] is not None for row in ok),
        "errors": dict(errors),
    }
    result["pass"] = (
        result["scope_ok"] and result["success"] == result["requests"]
        and (not quality_only or result["top5"] == result["requests"])
    )
    label = "quality" if quality_only else f"qps-{args.qps:g}"
    (output/f"{label}-requests.json").write_text(json.dumps(records, ensure_ascii=False, indent=2))
    (output/f"{label}-result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
    if not result["pass"]:
        raise SystemExit("Recall acceptance failed; see the recorded measurements.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("prepare", "quality", "load"))
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--documents", type=int, default=1000)
    parser.add_argument("--upload-concurrency", type=int, default=16)
    parser.add_argument("--index-timeout", type=float, default=1800)
    parser.add_argument("--qps", type=float, default=10)
    parser.add_argument("--duration", type=float, default=30)
    parser.add_argument("--timeout", type=float, default=15)
    args = parser.parse_args()
    if min(args.documents, args.upload_concurrency, args.qps, args.duration, args.timeout, args.index_timeout) <= 0 or round(args.qps * args.duration) < 1:
        parser.error("workload settings must produce at least one positive request")
    args.output.mkdir(parents=True, exist_ok=True)
    if args.phase == "prepare":
        prepare(args, args.output)
    else:
        asyncio.run(evaluate(args, args.output, args.phase == "quality"))


if __name__ == "__main__":
    main()
