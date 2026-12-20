"""Scale isolated local application processes behind Nginx and run the workload matrix."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import time

import httpx
from mixed_load import run_scene


REPO = Path(__file__).resolve().parents[2]
SCENES = (
    ("query-only", 1, 0, 16, 4),
    ("app-1", 1, 128, 16, 4),
    ("app-2", 2, 128, 16, 4),
    ("app-4", 4, 128, 16, 4),
    ("burst-app-4", 4, 256, 32, 8),
)


def wait_health(url, timeout=60):
    deadline = time.monotonic() + timeout
    with httpx.Client(trust_env=False, timeout=3) as client:
        while time.monotonic() < deadline:
            try:
                r = client.get(url + "/health")
                if r.status_code == 200 and r.json()["data"]["status"] == "ready":
                    return
            except (httpx.HTTPError, ValueError):
                pass
            time.sleep(0.2)
    raise RuntimeError(f"Health endpoint failed: {url}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixture", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--embedding-pid", type=int, action="append", required=True)
    parser.add_argument("--rerank-pid", type=int, action="append", required=True)
    parser.add_argument("--app-start-port", type=int, default=9461)
    parser.add_argument("--gateway-port", type=int, default=9493)
    parser.add_argument("--gateway-name", default="kbase-load-006-gateway")
    parser.add_argument("--scenes", nargs="+", choices=[s[0] for s in SCENES])
    parser.add_argument("--label-prefix", default="")
    parser.add_argument("--go-binary", default=str(REPO / "bin/kbase_server"), help="KBase Go application binary")
    args = parser.parse_args()
    output = Path(args.output).resolve()
    output.mkdir(parents=True, exist_ok=False)
    processes = []
    logs = []
    gateway = False
    summaries = []
    base = f"http://127.0.0.1:{args.gateway_port}"
    config = output / "nginx.conf"
    template = (REPO / "backend/deploy/nginx.conf").read_text()

    def scale(count):
        nonlocal gateway
        for i in range(len(processes), count):
            port = args.app_start_port + i
            log = (output / f"app-{i+1}.log").open("w")
            logs.append(log)
            command = [str(Path(args.go_binary).resolve()), "-listen", f"127.0.0.1:{port}", "-workers", "1"]
            process = subprocess.Popen(
                command, cwd=REPO,
                env=os.environ.copy(), stdout=log, stderr=subprocess.STDOUT,
            )
            processes.append(process)
            wait_health(f"http://127.0.0.1:{port}")
        servers = " ".join(f"server host.docker.internal:{args.app_start_port+i};" for i in range(count))
        merged = template.replace("set $backend app:9380;", "set $backend app_pool;")
        merged = merged.replace("server {", f"upstream app_pool {{ {servers} }}\nserver {{", 1)
        config.write_text(merged)
        if gateway:
            subprocess.run(["docker", "exec", args.gateway_name, "nginx", "-t"], check=True)
            subprocess.run(["docker", "exec", args.gateway_name, "nginx", "-s", "reload"], check=True)
        else:
            subprocess.run([
                "docker", "run", "-d", "--name", args.gateway_name,
                "-p", f"127.0.0.1:{args.gateway_port}:8080",
                "--mount", f"type=bind,source={config},target=/etc/nginx/conf.d/default.conf,readonly",
                "nginx:alpine",
            ], check=True, stdout=subprocess.DEVNULL)
            gateway = True
        wait_health(base)
        time.sleep(0.5)

    try:
        for label, replicas, n_docs, upload_concurrency, query_concurrency in SCENES:
            if args.scenes and label not in args.scenes:
                continue
            label = args.label_prefix + label
            scale(replicas)
            print(f"START {label}: {replicas} app processes, {n_docs} docs, "
                  f"{upload_concurrency} uploads, {query_concurrency} queries", flush=True)
            app_pids = [p.pid for p in processes]
            groups = {"app": app_pids, "embedding": args.embedding_pid, "rerank": args.rerank_pid}
            scene_args = argparse.Namespace(
                label=label, replicas=replicas, documents=n_docs, upload_concurrency=upload_concurrency,
                query_concurrency=query_concurrency, base_url=base, fixture=args.fixture,
                output=output / label, account="admin", deadline=900, sample_interval=1,
                process_groups=groups, pids=[pid for group in groups.values() for pid in group],
            )
            summary = run_scene(scene_args)
            summaries.append(summary)
            (output / "matrix-summary.json").write_text(json.dumps(summaries, ensure_ascii=False, indent=2))
            if not summary["pass"]:
                print(f"FAIL {label}: see scenario summary", flush=True)
        if not all(summary["pass"] for summary in summaries):
            raise SystemExit(1)
    finally:
        if gateway:
            subprocess.run(["docker", "rm", "-f", args.gateway_name], check=False, stdout=subprocess.DEVNULL)
        for process in processes:
            if process.poll() is None:
                process.terminate()
        for process in processes:
            try:
                process.wait(timeout=35)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
        for log in logs:
            log.close()


if __name__ == "__main__":
    main()
