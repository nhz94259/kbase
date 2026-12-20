"""Measure actual MiniMax QA latency and token usage for the benchmark's frozen retrieval results."""
import argparse
import concurrent.futures
import json
import os
import pathlib
import subprocess
import time

SYSTEM = ('你是京东售后客服。仅依据给定的知识证据回答用户问题。逐项说明适用条件、时限、费用和处理方式，'
          '不要编造规则。如果证据不足，说明缺失的信息。使用中文，简洁清楚，并以[编号]引用支持回答的证据。')


def request_answer(row, result, url, key, model):
    context = '\n\n'.join(f'[{i + 1}] {hit["document_name"]}\n{hit["context"]}'
                          for i, hit in enumerate(result['hits']))
    question = row['question']
    payload = {'model': model, 'messages': [{'role': 'system', 'content': SYSTEM},
               {'role': 'user', 'content': f'用户问题：{question["query"]}\n\n知识证据：\n{context}'}],
               'reasoning_effort': 'low', 'max_tokens': 2048, 'temperature': 0.1}
    config = ('url = ' + json.dumps(url.rstrip('/') + '/chat/completions') + '\nheader = '
              + json.dumps('Authorization: Bearer ' + key) + '\nheader = "Content-Type: application/json"\ndata = '
              + json.dumps(json.dumps(payload, ensure_ascii=True)) + '\n')
    failure = ''
    for attempt in range(1, 4):
        started = time.monotonic()
        try:
            proc = subprocess.run(['curl', '--config', '-', '-sS', '--max-time', '180', '-w', '\n%{http_code}'],
                                  input=config, text=True, capture_output=True, timeout=190)
            if proc.returncode:
                raise RuntimeError(proc.stderr.replace(key, '[redacted]')[:200])
            body, status = proc.stdout.rsplit('\n', 1)
            data = json.loads(body)
            if status != '200' or not data.get('choices'):
                raise RuntimeError(f'HTTP {status}: {str(data.get("base_resp") or data.get("error"))[:200]}')
            choice = data['choices'][0]
            answer = choice.get('message', {}).get('content', '').strip()
            usage = data.get('usage', {})
            if not answer or not usage.get('total_tokens') or choice.get('finish_reason') != 'stop':
                raise RuntimeError(f'incomplete response: {choice.get("finish_reason")}')
            return {'id': question['id'], 'set': question['set'], 'strategy': result['strategy'],
                    'answer': answer, 'usage': usage, 'generation_seconds': round(time.monotonic() - started, 4),
                    'context_chars': len(context), 'attempt': attempt}
        except Exception as exc:
            failure = str(exc).replace(key, '[redacted]')
            if '402' in failure or '401' in failure:
                break
            if attempt < 3:
                time.sleep(5 * attempt)
    return {'id': question['id'], 'set': question['set'], 'strategy': result['strategy'], 'error': failure}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--retrieval', type=pathlib.Path, required=True)
    parser.add_argument('--output', type=pathlib.Path, required=True)
    parser.add_argument('--questions', type=int, required=True)
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    url = os.environ['WORKSPACE_CHAT_URL']
    key = os.environ['WORKSPACE_CHAT_API_KEY']
    model = os.environ['WORKSPACE_CHAT_MODEL']
    done = set()
    if args.output.exists():
        for line in args.output.read_text().splitlines():
            row = json.loads(line)
            if 'error' not in row:
                done.add((row['id'], row['strategy']))
    submitted = set(done)
    pending = set()
    deadline = time.monotonic() + 1800
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool, args.output.open('a', encoding='utf-8') as file:
        while len(done) < args.questions * 3 and time.monotonic() < deadline:
            if args.retrieval.exists():
                for line in args.retrieval.read_text().splitlines():
                    try:
                        row = json.loads(line)
                    except json.JSONDecodeError:
                        continue  # writer is in the middle of appending a record
                    for result in row['results']:
                        job = (row['question']['id'], result['strategy'])
                        if job in submitted:
                            continue
                        submitted.add(job)
                        pending.add(pool.submit(request_answer, row, result, url, key, model))
            if pending:
                completed, pending = concurrent.futures.wait(pending, timeout=2, return_when=concurrent.futures.FIRST_COMPLETED)
                for future in completed:
                    answer = future.result()
                    file.write(json.dumps(answer, ensure_ascii=False) + '\n'); file.flush()
                    done.add((answer['id'], answer['strategy']))
                    print(f'{len(done)}/{args.questions * 3}', answer['id'], answer['strategy'],
                          answer.get('usage', {}).get('total_tokens'), answer.get('generation_seconds'),
                          answer.get('error', ''), flush=True)
            else:
                time.sleep(2)
    if len(done) != args.questions * 3:
        raise SystemExit(f'Incomplete generation: {len(done)}/{args.questions * 3}')


if __name__ == '__main__':
    main()
