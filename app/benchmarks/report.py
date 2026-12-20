"""Aggregate matrix evidence and optionally render comparison charts from recorded measurements."""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

from mixed_load import latency


def read_rows(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def overlap_metrics(summary, scene):
    samples = read_rows(scene / "samples.jsonl")
    queries = read_rows(scene / "queries.jsonl")
    interval = summary["sample_interval_s"]
    busy = [s for s in samples if s["queued"] + s["running"] > 0]
    overlapping = [
        q for q in queries if q["ok"] and any(
            q["start"] - interval <= s["at"] <= q["end"] for s in busy
        )
    ]
    start = max(busy[0]["at"], min(q["start"] for q in queries)) if busy else None
    end = min(busy[-1]["at"] + interval, max(q["end"] for q in queries)) if busy else None
    completed_during_overlap = sum(q["ok"] and start <= q["end"] <= end for q in queries) if busy else 0
    return {
        "overlapping_query_latency": latency([q["duration_s"] for q in overlapping]),
        "busy_interval_s": max(0, end - start) if busy else 0,
        "queries_completed_during_busy_interval": completed_during_overlap,
    }


def plot(summaries, root, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import numpy as np

    labels = [s["label"] for s in summaries]
    x = np.arange(len(labels))
    colors = ["#64748b", "#2563eb", "#0284c7", "#0f766e", "#b45309"][:len(labels)]
    figure, axes = plt.subplots(2, 2, figsize=(12, 7.6), layout="constrained")
    figure.suptitle("KBase mixed load | fixed real CPU model capacity", fontsize=15, fontweight="bold")
    axes[0, 0].bar(x, [s["query_per_s"] for s in summaries], color=colors)
    axes[0, 0].set_title("Achieved online query throughput")
    axes[0, 0].set_ylabel("successful queries / second")
    for i, s in enumerate(summaries):
        axes[0, 0].text(i, s["query_per_s"], f'{s["query_per_s"]:.3f}', ha="center", va="bottom", fontsize=9)
    for offset, key, color in [(-0.25, "p50_s", "#94a3b8"), (0, "p95_s", "#2563eb"), (0.25, "p99_s", "#b45309")]:
        axes[0, 1].bar(x + offset, [s["query_latency"][key] for s in summaries], width=0.24, color=color, label=key[:3].upper())
    axes[0, 1].set_title("End-to-end online query latency")
    axes[0, 1].set_ylabel("seconds")
    axes[0, 1].legend(frameon=False)
    axes[1, 0].bar(x, [s["indexed_docs_per_s"] for s in summaries], color=colors)
    axes[1, 0].set_title("Durable document indexing throughput")
    axes[1, 0].set_ylabel("published documents / second")
    for i, s in enumerate(summaries):
        if s["documents_requested"]:
            axes[1, 0].text(i, s["indexed_docs_per_s"], f'{s["indexed_docs_per_s"]:.2f}', ha="center", va="bottom", fontsize=9)
    for s, color in zip(summaries, colors):
        if not s["documents_requested"]:
            continue
        samples = read_rows(root / s["label"] / "samples.jsonl")
        origin = samples[0]["at"]
        axes[1, 1].plot([a["at"] - origin for a in samples], [a["queued"] + a["running"] for a in samples],
                        label=s["label"], color=color, linewidth=1.8)
    axes[1, 1].set_title("Pending ingestion backlog over time")
    axes[1, 1].set_xlabel("elapsed seconds")
    axes[1, 1].set_ylabel("queued + running documents")
    axes[1, 1].legend(frameon=False, fontsize=8)
    for ax in axes.flat:
        ax.spines[["top", "right"]].set_visible(False)
        ax.grid(axis="y", linewidth=0.6, alpha=0.25)
    for ax in (axes[0, 0], axes[0, 1], axes[1, 0]):
        ax.set_xticks(x, labels, rotation=18)
    figure.savefig(output / "load-comparison.png", dpi=180)
    plt.close(figure)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("matrix", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    root = args.matrix.resolve()
    output = root / "report"
    output.mkdir(exist_ok=True)
    summaries = json.loads((root / "matrix-summary.json").read_text())
    rows = []
    for summary in summaries:
        overlap = overlap_metrics(summary, root / summary["label"])
        summary.update(overlap)
        rows.append({
            "scenario": summary["label"], "replicas": summary["app_replicas"],
            "documents": summary["documents_requested"], "chunks": (summary["index_integrity"] or {}).get("chunks", 0),
            "upload_concurrency": summary["upload_concurrency"] if summary["documents_requested"] else 0,
            "query_concurrency": summary["query_concurrency"], "upload_success": summary["upload_success"],
            "query_success": summary["query_success"], "query_total": summary["queries"],
            "query_qps": summary["query_per_s"], "query_p50_s": summary["query_latency"]["p50_s"],
            "query_p95_s": summary["query_latency"]["p95_s"], "query_p99_s": summary["query_latency"]["p99_s"],
            "jd_p95_s": summary["jd_query_latency"]["p95_s"],
            "overlap_queries": overlap["overlapping_query_latency"]["count"],
            "overlap_p95_s": overlap["overlapping_query_latency"]["p95_s"],
            "upload_per_s": summary["upload_per_s"], "upload_p95_s": summary["upload_latency"]["p95_s"],
            "indexed_docs_per_s": summary["indexed_docs_per_s"], "indexed_chunks_per_s": summary["indexed_chunks_per_s"],
            "indexing_s": summary["indexing_s"], "index_p95_s": summary["index_latency"]["p95_s"],
            "peak_queue": summary["peak_queue"], "peak_embed_waiters": summary["peak_model_waiters"]["embedding"],
            "peak_rerank_waiters": summary["peak_model_waiters"]["rerank"],
            "peak_pg_connections": summary["peak_pg_connections"], "quality_passes": summary["quality_passes"],
            "baseline_max_score_error": summary["max_baseline_score_error"], "pass": summary["pass"],
        })
    with (output / "comparison.csv").open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    (output / "detailed-summary.json").write_text(json.dumps(summaries, ensure_ascii=False, indent=2))
    if args.plot:
        plot(summaries, root, output)
    print(output)


if __name__ == "__main__":
    main()
