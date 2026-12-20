"""Summarize the paired retrieval and answer-generation measurements."""
import argparse
import csv
import json
import math
import pathlib
import statistics


STRATEGIES = ('raw', 'tree', 'tree_graph')


def read_jsonl(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def timings(values):
    ordered = sorted(values)
    return {'mean': statistics.mean(ordered), 'median': statistics.median(ordered),
            'p95': ordered[math.ceil(len(ordered) * 0.95) - 1]}


def summarize(retrieval, answers):
    answer_by_key = {(row['id'], row['strategy']): row for row in answers if 'error' not in row}
    metrics = {}
    details = []
    for row in retrieval:
        question = row['question']
        for result in row['results']:
            key = (question['id'], result['strategy'])
            answer = answer_by_key[key]
            usage = answer['usage']
            sources = [item['source_id'] for item in result['hits']]
            accepted = set(question['accepted_sources'])
            required = set(question.get('required_sources') or [])
            relevant_rank = next((i + 1 for i, source in enumerate(sources) if source in accepted), 0)
            primary_rank = next((i + 1 for i, source in enumerate(sources) if source == question['primary_source']), 0)
            details.append({'set': question['set'], 'id': question['id'], 'query': question['query'],
                            'strategy': result['strategy'], 'source_ids': sources, 'relevant_rank': relevant_rank,
                            'primary_rank': primary_rank, 'required_hit': len(required & set(sources)),
                            'required_count': len(required), 'all_required': required <= set(sources),
                            'retrieval_seconds': result['retrieval_seconds'], 'generation_seconds': answer['generation_seconds'],
                            'total_seconds': result['retrieval_seconds'] + answer['generation_seconds'],
                            'prompt_tokens': usage['prompt_tokens'], 'completion_tokens': usage['completion_tokens'],
                            'total_tokens': usage['total_tokens'], 'context_chars': answer['context_chars'],
                            'raw_fallback_docs': sum(bool(item.get('raw_fallback')) for item in result['hits']),
                            'graph_added': result.get('graph_added', 0), 'candidate_documents': result.get('candidate_documents', 0)})
    for dataset in ('historical', 'multihop', 'all'):
        metrics[dataset] = {}
        for strategy in STRATEGIES:
            rows = [row for row in details if row['strategy'] == strategy and (dataset == 'all' or row['set'] == dataset)]
            n = len(rows)
            ranks = [row['relevant_rank'] for row in rows]
            primary = [row['primary_rank'] for row in rows]
            stats = {'count': n, 'top1': sum(rank == 1 for rank in ranks),
                     'top3': sum(0 < rank <= 3 for rank in ranks), 'top5': sum(0 < rank <= 5 for rank in ranks),
                     'mrr_at_5': statistics.mean(1 / rank if rank else 0 for rank in ranks),
                     'primary_top1': sum(rank == 1 for rank in primary), 'primary_top5': sum(0 < rank <= 5 for rank in primary),
                     'retrieval_seconds': timings([row['retrieval_seconds'] for row in rows]),
                     'generation_seconds': timings([row['generation_seconds'] for row in rows]),
                     'total_seconds': timings([row['total_seconds'] for row in rows]),
                     'mean_prompt_tokens': statistics.mean(row['prompt_tokens'] for row in rows),
                     'mean_completion_tokens': statistics.mean(row['completion_tokens'] for row in rows),
                     'mean_total_tokens': statistics.mean(row['total_tokens'] for row in rows),
                     'mean_context_chars': statistics.mean(row['context_chars'] for row in rows),
                     'raw_fallback_docs': sum(row['raw_fallback_docs'] for row in rows),
                     'mean_candidate_documents': statistics.mean(row['candidate_documents'] for row in rows)}
            multi = [row for row in rows if row['required_count']]
            if multi:
                stats.update(all_required_count=sum(row['all_required'] for row in multi),
                             multi_count=len(multi),
                             mean_required_recall=statistics.mean(row['required_hit'] / row['required_count'] for row in multi))
            metrics[dataset][strategy] = stats
    return metrics, details


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--retrieval', type=pathlib.Path, required=True)
    parser.add_argument('--qa', type=pathlib.Path, required=True)
    parser.add_argument('--output-dir', type=pathlib.Path, required=True)
    args = parser.parse_args()
    metrics, details = summarize(read_jsonl(args.retrieval), read_jsonl(args.qa))
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / 'metrics.json').write_text(json.dumps(metrics, ensure_ascii=False, indent=2))
    with (args.output_dir / 'per-question.csv').open('w', encoding='utf-8-sig', newline='') as file:
        writer = csv.DictWriter(file, fieldnames=list(details[0]))
        writer.writeheader()
        writer.writerows(dict(row, source_ids=' | '.join(row['source_ids'])) for row in details)
    print(json.dumps(metrics, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
