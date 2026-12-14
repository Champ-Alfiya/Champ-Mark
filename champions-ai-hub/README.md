# Champions AI Model Hub (local prototype)

Not deployed. Runs only on this Mac.

## Start it
    cd ~/champions-ai-hub
    python3 server.py          # then open http://localhost:8765

## What it reads
- Team usage: OpenRouter management key in ~/llm-benchmark/.openrouter_key (refreshed every 6 hours and on "Update now").
  Benchmark testing keys (names matching "Q4 Testing") are left out of team usage.
- Benchmark results: ~/llm-benchmark/results/scores.csv
- Advisor calls: testing key in ~/llm-benchmark/.openrouter_test_key (about $0.0002 per question).

## Files people add through the page
- data/feedback.jsonl - team notes and ratings
- data/benchmark_queue.json - benchmark requests
- data/videos.json - tutorial videos the team approved per model

## Logo
Drop the official Champions logo into static/ as logo.svg or logo.png; the page uses it automatically.

## Before deploying for the team
Needs: a host the team can reach, sign-in, the management key kept server-side, and Deep's approval.
