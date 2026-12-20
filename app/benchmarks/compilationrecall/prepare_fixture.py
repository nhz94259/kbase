"""Read the source library and its current compilation products using authorized APIs."""
import argparse
import json
import os
import pathlib
import re
import time
import urllib.request


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', required=True)
    parser.add_argument('--team', required=True)
    parser.add_argument('--library', required=True)
    parser.add_argument('--account', default='admin')
    parser.add_argument('--output', type=pathlib.Path, required=True)
    args = parser.parse_args()
    password = os.environ['KBASE_BENCH_PASSWORD']
    base = args.base.rstrip('/')
    endpoint = f'/api/v1/knowledge-workspace/teams/{args.team}/libraries/{args.library}'

    def call(path, body=None, token=None):
        headers = {'Content-Type': 'application/json', 'X-Knowledge-Workspace-Team': args.team}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        request = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                                         headers=headers)
        with urllib.request.urlopen(request, timeout=60) as response:
            payload = json.load(response)
        if payload['code'] != 0:
            raise RuntimeError(payload.get('message'))
        return payload['data']

    user = call('/api/v1/auth/login', {'account': args.account, 'password': password})['access_token']
    started = time.monotonic()
    overview = call(endpoint + '/compilation/library', token=user)
    if overview['tree_documents'] != overview['indexed_documents'] or overview['graph_documents'] != overview['indexed_documents']:
        raise RuntimeError('The target library must have both current compilation products for every indexed document.')
    here = pathlib.Path(__file__).resolve().parent
    cases = [dict(item, set='historical') for item in json.loads((here / 'historical.json').read_text())]
    cases.extend(dict(item, set='multihop', accepted_sources=item['required_sources'], primary_source=item['required_sources'][0])
                 for item in json.loads((here / 'multihop.json').read_text()))
    documents = []
    for doc in overview['documents']:
        if not doc['indexed']:
            continue
        docid = doc['id']
        rows = call(f'/api/v1/datasets/{args.library}/documents/{docid}/chunks?page=1&page_size=100', token=user)['chunks']
        text = '\n'.join(row['content'] for row in rows)
        source_ids = set(re.findall(r'https://help\.jd\.com/user/issue/([0-9]+-[0-9]+)\.html', text))
        if len(source_ids) != 1:
            raise RuntimeError(f'Expected one JD source link in {doc["name"]}')
        artifact_ids = {doc['tree']['artifact_id'], doc['graph_artifact_id']}
        history = call(endpoint + '/compilation?document_id=' + docid, token=user)
        artifacts = {item['kind']: item['output']['Products'] for item in history if item['id'] in artifact_ids}
        if set(artifacts) != {'tree', 'graph'}:
            raise RuntimeError(f'Incomplete actual products for {doc["name"]}')
        products = []
        for kind, items in artifacts.items():
            for item in items:
                product_kind = item.get('Meta', {}).get('kind')
                if kind == 'tree' and product_kind != 'claim' or kind == 'graph' and product_kind not in ('entity', 'relation'):
                    continue
                if not item.get('Vector'):
                    raise RuntimeError(f'Missing {product_kind} vector in {doc["name"]}')
                products.append({'id': item['ID'], 'kind': product_kind, 'content': item['Content'],
                                 'meta': item['Meta'], 'vector': item['Vector']})
        documents.append({'id': docid, 'name': doc['name'], 'source_id': source_ids.pop(), 'text': text, 'products': products})
    fixture = {'base': base, 'team_id': args.team, 'library_id': args.library, 'cases': cases,
               'documents': documents, 'graph': overview['graph'], 'load_seconds': round(time.monotonic() - started, 3)}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x', encoding='utf-8') as f:
        json.dump(fixture, f, ensure_ascii=False)
    print(f'{len(documents)} documents, {sum(len(doc["products"]) for doc in documents)} compiled rows, {len(cases)} questions, loaded in {fixture["load_seconds"]}s')


if __name__ == '__main__':
    main()
