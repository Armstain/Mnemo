"""Compare paired synthetic runs without uploading any notebook data."""
import json
from pathlib import Path
from statistics import median

samples = {}
for version in ['previous', 'current']:
    lines = [json.loads(row) for row in Path(version + '.jsonl').read_text().splitlines()]
    assert len(lines) == 6
    samples[version] = {
        'bytes': median(row['writtenBytes'] for row in lines[::2]),
        'p95Ms': median(row['p95SaveMs'] for row in lines[1::2]),
        'heapMiB': median(row['filledHeapMiB'] for row in lines[1::2]),
    }
    print(version, samples[version])
assert samples['current']['bytes'] < samples['previous']['bytes'] * 0.25
if samples['current']['p95Ms'] > 250:
    print('::warning::Chromium median p95 exceeded the 250 ms lab target')
