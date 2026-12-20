"""Validate load acceptance metric and generated workload semantics."""

import math

from benchmarks.mixed_load import latency, make_document, percentile, quality_check, throughput


def test_nearest_rank_percentiles_and_empty_series():
    assert percentile([], 95) is None
    values = [9, 2, 1, 7, 3]
    assert percentile(values, 50) == 3
    assert percentile(values, 95) == 9
    assert latency(values) == {
        "count": 5, "p50_s": 3, "p95_s": 9, "p99_s": 9, "max_s": 9, "mean_s": 4.4,
    }
    assert latency([])["count"] == 0
    assert latency([])["max_s"] is None


def test_quality_requires_order_full_scope_snippet_and_finite_scores():
    expected = [
        {"id": "a", "snippet": "first", "score": 0.9},
        {"id": "b", "snippet": "second", "score": 0.4},
    ]
    actual = [
        {"chunk_id": r["id"], "snippet": r["snippet"], "score": r["score"], "library_id": "library"}
        for r in expected
    ]
    assert quality_check(expected, actual, "library")["pass"]
    assert not quality_check(expected, actual[::-1], "library")["pass"]
    assert not quality_check(expected, actual[:1], "library")["pass"]
    assert not quality_check(expected, [{**actual[0], "snippet": "changed"}, actual[1]], "library")["pass"]
    assert not quality_check(expected, [{**actual[0], "library_id": "foreign"}, actual[1]], "library")["pass"]
    assert not quality_check(expected, [{**actual[0], "score": 0.8}, actual[1]], "library")["pass"]
    assert not quality_check(expected, [{**actual[0], "score": math.nan}, actual[1]], "library")["pass"]


def test_closed_loop_throughput_only_counts_success_over_wall_time():
    rows = [
        {"start": 0, "end": 4, "ok": True},
        {"start": 1, "end": 5, "ok": True},
        {"start": 4, "end": 6, "ok": False},
    ]
    assert throughput(rows) == 2 / 6
    assert throughput([]) == 0


def test_generated_workload_is_repeatable_and_multiformat():
    files = [make_document(i) for i in range(128)]
    assert files == [make_document(i) for i in range(128)]
    assert len({name for name, _ in files}) == 128
    assert {name.rsplit(".", 1)[1] for name, _ in files} == {"txt", "md", "csv"}
    assert all(len(payload.decode("utf-8")) > 420 for _, payload in files)
