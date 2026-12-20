"""Run a real KBase mixed upload/index/query workload against an isolated environment."""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import threading
import time

import httpx
import numpy as np
import psycopg
from psycopg.rows import dict_row


API = "/api/v1"
WORKSPACE = f"{API}/knowledge-workspace"
ANCHOR_QUERY = "北辰校准专项 ZETA-Q7 的校准标准是什么？"
ANCHOR_TEXT = "北辰校准专项 ZETA-Q7 校准标准：使用 17.35 厘米的标准量块，温度保持 22 摄氏度，完成三次重复测量。"


def percentile(values, percent):
    """Nearest-rank percentile; empty series have no observation."""
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(0, math.ceil(len(ordered) * percent / 100) - 1)]


def latency(values):
    return {
        "count": len(values),
        "p50_s": percentile(values, 50),
        "p95_s": percentile(values, 95),
        "p99_s": percentile(values, 99),
        "max_s": max(values) if values else None,
        "mean_s": sum(values) / len(values) if values else None,
    }


def quality_check(expected, actual, library_id):
    scores = [abs(a["score"] - b["score"]) for a, b in zip(expected, actual)]
    result = {
        "same_order": [r["id"] for r in expected] == [r["chunk_id"] for r in actual],
        "same_snippets": [r["snippet"] for r in expected] == [r["snippet"] for r in actual],
        "max_score_error": max(scores, default=None),
        "authorized_scope": all(hit["library_id"] == library_id for hit in actual),
    }
    result["pass"] = (
        result["same_order"] and result["same_snippets"] and result["authorized_scope"]
        and bool(scores) and all(math.isfinite(score) and score <= 1e-5 for score in scores)
    )
    return result


def make_document(index):
    """Stable, multi-passage synthetic service manual with three text-based file types."""
    model = f"KB-{index:04d}"
    sections = [
        f"{model} 型设备售后服务指南。产品用于远程监测，额定电压为 {24 + index % 3 * 12}V，服务编号为 {index + 32000}。"
        "申请服务前请准备购买凭证、产品序列号、故障时间和使用环境。客服核验成功后记录问题与联系人，按处理类型生成独立工单。"
        "若设备出现报警，先核对电源连接和接口状态，并保存告警截图。不要自行拆解尚在质保期内的设备。"
        "客服须核对订单、设备版本和已提交的诊断结果，确认后安排检测。收到检测报告后沟通方案、预计处理周期和回寄方式。",
        "物流与收货规范。退回设备之前，应当按照服务单提供的包装要求，将易损接口加装保护。提交寄件信息与快递单号，"
        "运输过程中保留物流记录。如果显示签收但服务单未更新，应联系售后人员核对入库信息。"
        "换货应在收到旧设备后检查外观、配件和条码，再依据库存安排发货。退款依照原支付渠道处理，具体到账时间以渠道实际进度为准。",
        "技术支持记录。维修人员应将故障现象、测试条件、原因和处理步骤逐项登记。"
        "如发现误操作，需要告知客户正确使用方法；若确认硬件故障，则记录可更换部件和复测结论。"
        "复测包括供电稳定性、接口通讯以及连续运行状态。客服回复时要明确当前工单进度、下一步所需材料及联系渠道。"
        "关闭工单前再次确认服务结果，对需继续跟踪的问题进行标记，后续可根据服务编号查询。",
        f"处理归档。{model} 的服务记录必须与对应订单保持一致，复检人员对检测结论进行复核。"
        "电子附件包括检测照片、物流凭证和维修记录；对于无法确认的问题，应安排专业工程师进一步判断。"
        "用户可在个人订单的售后服务入口查询当前状态，人工服务应按照工单标签分配至对应业务组。",
    ]
    kind = ("txt", "md", "csv")[index % 3]
    if kind == "md":
        text = f"# {model} 售后服务\n\n" + "\n\n".join(f"## 第 {i + 1} 节\n{section}" for i, section in enumerate(sections))
    elif kind == "csv":
        text = "编号,内容\n" + "\n".join(f'{model}-{i + 1},"{section}"' for i, section in enumerate(sections))
    else:
        text = "\n\n".join(sections)
    return f"{model}.{kind}", text.encode("utf-8")


def response_data(response):
    if response.status_code != 200:
        raise RuntimeError(f"HTTP {response.status_code}: {response.text[:180]}")
    body = response.json()
    if body["code"] != 0:
        raise RuntimeError(f"API code {body['code']}: {body.get('message', '')[:180]}")
    return body["data"]


def sample_processes(pids):
    if not pids:
        return {}
    result = subprocess.run(
        ["ps", "-o", "pid=,pcpu=,rss=", "-p", ",".join(str(pid) for pid in pids)],
        capture_output=True, text=True, check=False,
    )
    samples = {}
    for row in result.stdout.splitlines():
        pid, cpu, rss = row.split()
        samples[int(pid)] = {"cpu_percent": float(cpu), "rss_mib": int(rss) / 1024}
    return samples


class Monitor:
    def __init__(self, dsn, library_id, anchor_id, pids, interval=1.0):
        self.dsn = dsn
        self.library_id = library_id
        self.anchor_id = anchor_id
        self.pids = pids
        self.interval = interval
        self.samples = []
        self.completion = {}
        self.error = None
        self.stop_event = threading.Event()
        self.backlog_seen = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True)

    def run(self):
        try:
            with psycopg.connect(self.dsn, row_factory=dict_row, autocommit=True) as conn:
                while not self.stop_event.is_set():
                    at = time.monotonic()
                    epoch = time.time()
                    docs = conn.execute(
                        """SELECT id, ingestion_status, ingestion_stage, queued_at, retry_count, chunk_count
                           FROM documents WHERE library_id=%s AND id<>%s""",
                        (self.library_id, self.anchor_id),
                    ).fetchall() if self.library_id else []
                    queued = sum(d["ingestion_status"] == "SCHEDULED" for d in docs)
                    running = sum(d["ingestion_status"] == "RUNNING" for d in docs)
                    completed = sum(d["ingestion_status"] == "COMPLETED" for d in docs)
                    failed = sum(d["ingestion_status"] == "FAILED" for d in docs)
                    for doc in docs:
                        if doc["ingestion_status"] == "COMPLETED":
                            self.completion.setdefault(doc["id"], {
                                "observed_at": at, "queue_to_publish_s": max(0, epoch - doc["queued_at"]),
                            })
                    waiters = {r["kind"]: r["count"] for r in conn.execute(
                        "SELECT kind, count(*) AS count FROM model_waiters GROUP BY kind"
                    )}
                    permits = {r["kind"]: r["count"] for r in conn.execute(
                        "SELECT kind, count(*) AS count FROM model_permits GROUP BY kind"
                    )}
                    pg_connections = conn.execute(
                        "SELECT count(*) AS count FROM pg_stat_activity WHERE datname=current_database()"
                    ).fetchone()["count"]
                    processes = sample_processes(self.pids)
                    sample = {
                        "at": at, "total": len(docs), "queued": queued, "running": running,
                        "completed": completed, "failed": failed,
                        "parse_queued": sum(d["ingestion_status"] == "SCHEDULED" and d["ingestion_stage"] == "parse" for d in docs),
                        "embed_queued": sum(d["ingestion_status"] == "SCHEDULED" and d["ingestion_stage"] == "embed" for d in docs),
                        "parse_running": sum(d["ingestion_status"] == "RUNNING" and d["ingestion_stage"] == "parse" for d in docs),
                        "embed_running": sum(d["ingestion_status"] == "RUNNING" and d["ingestion_stage"] == "embed" for d in docs),
                        "retried_docs": sum(d["retry_count"] > 0 for d in docs),
                        "chunks": sum(d["chunk_count"] for d in docs),
                        "oldest_queue_s": max((epoch - d["queued_at"] for d in docs if d["ingestion_status"] == "SCHEDULED"), default=0),
                        "waiters": waiters, "permits": permits, "pg_connections": pg_connections,
                        "processes": processes,
                    }
                    self.samples.append(sample)
                    if queued or running:
                        self.backlog_seen.set()
                    self.stop_event.wait(self.interval)
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        self.thread.join(10)
        if self.thread.is_alive():
            raise RuntimeError("monitor did not stop")
        if self.error:
            raise RuntimeError(self.error)


def validate_index(dsn, library_id, anchor_id, uploads, model_name):
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        documents = conn.execute(
            """SELECT id,name,sha256,ingestion_status,revision,published_revision,chunk_count,lease_token
               FROM documents WHERE library_id=%s AND id<>%s""",
            (library_id, anchor_id),
        ).fetchall()
        chunks = conn.execute(
            """SELECT c.document_id,c.ordinal,c.embedding,c.embedding_dim,c.embedding_model
               FROM chunks c JOIN documents d ON c.document_id=d.id
               WHERE d.library_id=%s AND d.id<>%s""",
            (library_id, anchor_id),
        ).fetchall()
        staged = conn.execute(
            """SELECT (SELECT count(*) FROM parsed_documents p JOIN documents d ON p.document_id=d.id WHERE d.library_id=%s) AS parsed,
               (SELECT count(*) FROM embedding_checkpoints c JOIN documents d ON c.document_id=d.id WHERE d.library_id=%s) AS checkpoints,
               (SELECT count(*) FROM model_waiters) AS waiters,
               (SELECT count(*) FROM model_permits) AS permits""",
            (library_id, library_id),
        ).fetchone()
    expected = {r["document_id"]: (r["name"], r["sha256"]) for r in uploads if r["ok"]}
    actual = {r["id"]: (r["name"], r["sha256"]) for r in documents}
    by_doc = Counter(c["document_id"] for c in chunks)
    ordinals = {(c["document_id"], c["ordinal"]) for c in chunks}
    valid_vectors = 0
    for chunk in chunks:
        vector = np.frombuffer(chunk["embedding"], dtype="<f4")
        if (len(vector) == chunk["embedding_dim"] and len(vector) > 0 and np.isfinite(vector).all()
                and abs(float(np.linalg.norm(vector)) - 1.0) <= 1e-4
                and chunk["embedding_model"] == model_name):
            valid_vectors += 1
    revisions = all(
        d["ingestion_status"] == "COMPLETED" and d["published_revision"] == d["revision"] == 0
        and d["lease_token"] is None and d["chunk_count"] == by_doc[d["id"]] > 0
        for d in documents
    )
    passed = (
        expected == actual and len(documents) == len(uploads) and len(ordinals) == len(chunks)
        and revisions and valid_vectors == len(chunks) and all(value == 0 for value in staged.values())
    )
    return {
        "pass": passed, "documents": len(documents), "chunks": len(chunks), "valid_vectors": valid_vectors,
        "exact_file_hashes": expected == actual, "published_revisions": revisions,
        "unique_document_ordinals": len(ordinals) == len(chunks), "remaining": staged,
    }


def throughput(rows):
    if not rows:
        return 0.0
    span = max(r["end"] for r in rows) - min(r["start"] for r in rows)
    return sum(r["ok"] for r in rows) / span if span else 0.0


def run_scene(args):
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=False)
    fixture = Path(args.fixture)
    source = json.loads((fixture / "location.json").read_text())
    cases = json.loads((fixture / "evaluation-progress.json").read_text())
    assert len(cases) == 20
    dsn = os.environ["WORKSPACE_DATABASE_URL"]
    started = time.monotonic()
    client = httpx.Client(
        base_url=args.base_url, timeout=httpx.Timeout(300.0, connect=5.0), trust_env=False,
        limits=httpx.Limits(max_connections=args.upload_concurrency + args.query_concurrency + 12),
    )
    with client:
        login = response_data(client.post(API + "/auth/login", json={
            "account": args.account, "password": os.environ["KBASE_LOAD_PASSWORD"],
        }))
        auth = {"Authorization": "Bearer " + login["access_token"]}
        jd_team, jd_library = source["team"]["id"], source["library"]["id"]

        def token(team, library):
            value = response_data(client.post(
                f"{WORKSPACE}/teams/{team}/libraries/{library}/tokens",
                headers=auth, json={"name": f"load-{args.label}"},
            ))
            return {"Authorization": "Bearer " + value["token"]}

        jd_token = token(jd_team, jd_library)
        models = response_data(client.get(WORKSPACE + "/models", headers=auth))
        work_team = work_library = anchor_id = None
        work_token = owner = endpoint = None
        if args.documents:
            team = response_data(client.post(WORKSPACE + "/teams", headers=auth, json={"name": f"混合压测 {args.label}"}))
            work_team = team["id"]
            library = response_data(client.post(
                f"{WORKSPACE}/teams/{work_team}/libraries", headers=auth, json={"name": f"压测文档 {args.label}"},
            ))
            work_library = library["id"]
            owner = {**auth, "X-Knowledge-Workspace-Team": work_team}
            endpoint = f"{API}/datasets/{work_library}/documents"
            anchor_id = response_data(client.post(
                endpoint, headers=owner, files={"file": ("anchor.txt", ANCHOR_TEXT.encode())},
            ))[0]["id"]
            work_token = token(work_team, work_library)
            anchor_deadline = time.monotonic() + 180
            while True:
                status = response_data(client.get(endpoint, headers=owner, params={"id": anchor_id}))["docs"][0]
                if status["ingestion_status"] == "COMPLETED":
                    break
                if status["ingestion_status"] == "FAILED" or time.monotonic() >= anchor_deadline:
                    raise RuntimeError("Anchor did not index")
                time.sleep(0.25)

        monitor = Monitor(dsn, work_library, anchor_id, args.pids, args.sample_interval)
        uploads, queries = [], []
        lock = threading.Lock()

        def record(row, rows, file):
            with lock:
                rows.append(row)
                with (output / file).open("a") as stream:
                    stream.write(json.dumps(row, ensure_ascii=False) + "\n")

        def upload(index):
            name, body = make_document(index)
            row = {"index": index, "name": name, "sha256": hashlib.sha256(body).hexdigest(), "bytes": len(body),
                   "start": time.monotonic(), "ok": False}
            try:
                response = client.post(endpoint, headers=owner, files={"file": (name, body)},
                                       data={"parent_path": f"批量导入/第{index // 32 + 1}组"})
                row["status"] = response.status_code
                doc = response_data(response)[0]
                row.update(ok=True, document_id=doc["id"])
            except Exception as exc:
                row["error"] = f"{type(exc).__name__}: {exc}"
            finally:
                row["end"] = time.monotonic()
                row["duration_s"] = row["end"] - row["start"]
                record(row, uploads, "uploads.jsonl")

        def query(case):
            is_anchor = case.get("anchor", False)
            library_id = work_library if is_anchor else jd_library
            team_id = work_team if is_anchor else jd_team
            headers = work_token if is_anchor else jd_token
            row = {"id": case["id"], "kind": "active_library" if is_anchor else "jd_baseline",
                   "start": time.monotonic(), "ok": False}
            try:
                response = client.post(f"{WORKSPACE}/teams/{team_id}/query", headers=headers,
                                       json={"dataset_ids": [library_id], "query": case["query"], "top_k": 5})
                row["status"] = response.status_code
                hits = response_data(response)["results"]
                row["hits"] = [{"chunk_id": h["chunk_id"], "document_id": h["document_id"], "score": h["score"]} for h in hits]
                if is_anchor:
                    visible = any(h["document_id"] == anchor_id and "ZETA-Q7" in h["snippet"] for h in hits)
                    scope = all(h["library_id"] == library_id for h in hits)
                    row["quality"] = {"anchor_hit": visible, "authorized_scope": scope, "pass": visible and scope}
                else:
                    row["quality"] = quality_check(case["results"], hits, library_id)
                row["ok"] = True
            except Exception as exc:
                row["error"] = f"{type(exc).__name__}: {exc}"
            finally:
                row["end"] = time.monotonic()
                row["duration_s"] = row["end"] - row["start"]
                record(row, queries, "queries.jsonl")

        # Query ordering is fixed across scenarios and interleaves the busy library.
        workload = []
        for i, case in enumerate(cases):
            workload.append(case)
            if args.documents and i in (0, 4, 9, 14):
                workload.append({"id": f"active-{i + 1}", "anchor": True, "query": ANCHOR_QUERY})

        monitor.start()
        measurement_start = time.monotonic()
        try:
            with ThreadPoolExecutor(max_workers=args.upload_concurrency) as upload_pool:
                upload_futures = [upload_pool.submit(upload, i) for i in range(args.documents)]
                if args.documents and not monitor.backlog_seen.wait(30):
                    raise RuntimeError("No ingestion backlog was observed")
                with ThreadPoolExecutor(max_workers=args.query_concurrency) as query_pool:
                    query_futures = [query_pool.submit(query, case) for case in workload]
                    for future in upload_futures:
                        future.result()
                    print(f"{args.label}: uploaded {sum(r['ok'] for r in uploads)}/{args.documents}", flush=True)
                    for future in query_futures:
                        future.result()
            # Wait for accepted documents to drain independently of HTTP completion.
            deadline = measurement_start + args.deadline
            accepted_count = sum(row["ok"] for row in uploads)
            while args.documents and len(monitor.completion) + (monitor.samples[-1]["failed"] if monitor.samples else 0) < accepted_count:
                if time.monotonic() >= deadline or monitor.error:
                    break
                time.sleep(0.25)
            # Leave one sample after the final request to observe empty model gates.
            time.sleep(args.sample_interval * 1.1)
        finally:
            monitor.stop()

        with (output / "samples.jsonl").open("w") as stream:
            for sample in monitor.samples:
                stream.write(json.dumps(sample) + "\n")
        index = validate_index(dsn, work_library, anchor_id, uploads, models["embedding_model"]) if args.documents else None
        samples = monitor.samples
        query_overlap = sum(
            any(s["queued"] + s["running"] > 0 and r["start"] - args.sample_interval <= s["at"] <= r["end"]
                for s in samples)
            for r in queries
        )
        peak = lambda key: max((s[key] for s in samples), default=0)
        model_wait = {kind: max((s["waiters"].get(kind, 0) for s in samples), default=0) for kind in ("embedding", "rerank")}
        model_permits = {kind: max((s["permits"].get(kind, 0) for s in samples), default=0) for kind in ("embedding", "rerank")}
        model_limits = {kind: int(os.getenv(f"WORKSPACE_{kind.upper()}_MAX_CONCURRENCY", "1"))
                        for kind in ("embedding", "rerank")}
        completion = monitor.completion
        indexing_s = max((value["observed_at"] for value in completion.values()), default=measurement_start) - measurement_start
        resource = {}
        for role, pids in args.process_groups.items():
            rss, cpu = [], []
            for sample in samples:
                proc = [sample["processes"][pid] for pid in pids if pid in sample["processes"]]
                rss.append(sum(p["rss_mib"] for p in proc))
                cpu.append(sum(p["cpu_percent"] for p in proc))
            resource[role] = {"peak_rss_mib": max(rss, default=0), "peak_cpu_percent": max(cpu, default=0),
                              "mean_cpu_percent": sum(cpu)/len(cpu) if cpu else 0}
        stable_queries = [r for r in queries if r["kind"] == "jd_baseline"]
        quality_passes = sum(r.get("quality", {}).get("pass", False) for r in queries)
        score_errors = [r["quality"]["max_score_error"] for r in stable_queries if r.get("quality", {}).get("max_score_error") is not None]
        summary = {
            "label": args.label, "app_replicas": args.replicas, "models": models,
            "documents_requested": args.documents, "upload_concurrency": args.upload_concurrency,
            "query_concurrency": args.query_concurrency, "upload_success": sum(r["ok"] for r in uploads),
            "queries": len(queries), "query_success": sum(r["ok"] for r in queries),
            "quality_passes": quality_passes, "baseline_passes": sum(r.get("quality", {}).get("pass", False) for r in stable_queries),
            "max_baseline_score_error": max(score_errors, default=None), "query_overlap": query_overlap,
            "upload_latency": latency([r["duration_s"] for r in uploads if r["ok"]]),
            "query_latency": latency([r["duration_s"] for r in queries if r["ok"]]),
            "jd_query_latency": latency([r["duration_s"] for r in stable_queries if r["ok"]]),
            "index_latency": latency([v["queue_to_publish_s"] for v in completion.values()]),
            "upload_per_s": throughput(uploads), "query_per_s": throughput(queries),
            "indexed_docs_per_s": len(completion) / indexing_s if indexing_s > 0 else 0,
            "indexed_chunks_per_s": index["chunks"] / indexing_s if index and indexing_s > 0 else 0,
            "indexing_s": indexing_s, "query_window_s": max(r["end"] for r in queries)-min(r["start"] for r in queries),
            "makespan_s": time.monotonic() - measurement_start,
            "scene_s": time.monotonic() - started,
            "peak_queue": peak("queued"), "peak_running": peak("running"),
            "peak_parse_queue": peak("parse_queued"), "peak_embed_queue": peak("embed_queued"),
            "peak_oldest_wait_s": peak("oldest_queue_s"), "peak_model_waiters": model_wait,
            "peak_model_permits": model_permits, "model_limits": model_limits, "peak_retried_docs": peak("retried_docs"),
            "peak_pg_connections": peak("pg_connections"), "resource": resource,
            "sample_interval_s": args.sample_interval, "sample_count": len(samples), "index_integrity": index,
            "errors": [{"id": r.get("id", r.get("index")), "error": r.get("error", "quality mismatch")} for r in uploads + queries if not r["ok"] or ("quality" in r and not r["quality"]["pass"])],
        }
        summary["pass"] = (
            summary["upload_success"] == args.documents and summary["query_success"] == len(workload)
            and quality_passes == len(workload) and summary["baseline_passes"] == 20
            and all(v <= model_limits[kind] for kind, v in model_permits.items()) and summary["makespan_s"] <= args.deadline
            and (not args.documents or (
                index["pass"] and query_overlap > 0 and summary["peak_queue"] > 0
                and len(completion) == args.documents and indexing_s <= args.deadline
            ))
        )
        (output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
        print(f"{args.label}: {summary['query_success']}/{len(workload)} queries, "
              f"{len(completion)}/{args.documents} indexed, QPS={summary['query_per_s']:.3f}, "
              f"p95={summary['query_latency']['p95_s']:.3f}s, pass={summary['pass']}", flush=True)
        return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--fixture", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--replicas", type=int, required=True)
    parser.add_argument("--documents", type=int, default=128)
    parser.add_argument("--upload-concurrency", type=int, default=16)
    parser.add_argument("--query-concurrency", type=int, default=4)
    parser.add_argument("--sample-interval", type=float, default=1)
    parser.add_argument("--deadline", type=float, default=900)
    parser.add_argument("--account", default="admin")
    parser.add_argument("--app-pids", type=int, nargs="*", default=[])
    parser.add_argument("--embedding-pids", type=int, nargs="*", default=[])
    parser.add_argument("--rerank-pids", type=int, nargs="*", default=[])
    args = parser.parse_args()
    args.process_groups = {"app": args.app_pids, "embedding": args.embedding_pids, "rerank": args.rerank_pids}
    args.pids = [pid for pids in args.process_groups.values() for pid in pids]
    if not run_scene(args)["pass"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
