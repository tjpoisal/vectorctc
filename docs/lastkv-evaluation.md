# LastKV-backed semantic review

Reviewed January 1, 2027. Status: optional vLLM transport configuration and local HTTP regression coverage. No LastKV model has been installed, measured or deployed by this change.

The supplied [video](https://www.youtube.com/shorts/ezRR0eVJqmQ) concerns inference-cache efficiency. Its detailed description and [primary explanation](https://zefancai.com/en/blog/lastkv/) were reviewed; playback and transcript were unavailable. [LastKV](https://github.com/Zefan-Cai/LastKV) needs adapted weights and a compatible serving runtime. Its author-reported global KV reduction is not a reduction in VectorCTC storage, model weights or proof of better code review. Code licensing and base-model weight licensing must be checked separately.

## Opt-in configuration

After an operator separately provisions and verifies a compatible endpoint, set:

```sh
export CTC_SEMANTIC=on
export CTC_SEMANTIC_PROVIDER=vllm
export CTC_SEMANTIC_BASE_URL=http://127.0.0.1:8000/v1
export CTC_SEMANTIC_MODEL=lastkv-evaluation
```

The model name is an example operator-selected alias, not an automatic download or a verified checkpoint. Without explicit opt-in the review stays off. Loopback servers may omit authentication. Non-loopback servers require HTTPS and `CTC_SEMANTIC_API_KEY` or `CTC_SEMANTIC_API_KEY_FILE`. Ambient vendor credentials are not forwarded. JSON mode is off for vLLM unless explicitly enabled with `CTC_SEMANTIC_JSON_MODE=on`, because backend support must be verified. Review output is capped at 1,500 tokens and existing request timeouts apply.

This is the existing optional semantic-review path. Invalid configuration makes that optional step unavailable and is reported through its existing availability reason; deterministic gates still run. A server or parsing failure follows the existing semantic-review failure behavior. This change does not strengthen optional semantic review into a mandatory control or alter native-write interception, approval rules, audit evidence, or Unimatrix synchronization.

## Qualification

Compare the base and adapted checkpoints on the same labeled allowed and prohibited code changes. Record missed prohibited changes, false positives, output-schema validity, timeout/error behavior and per-case decisions before calculating aggregates. Include long diffs, conflicting instructions, repository policy, tool-schema changes and context boundaries. Reject promotion if a known deterministic rejection can be bypassed or if semantic review regresses beyond an explicitly accepted threshold.

Measure GPU KV allocation separately from total VRAM, and record checkpoint/runtime revisions, prompt tokens, output tokens, p95 latency and throughput at fixed concurrency. A tenfold KV claim is not permission to multiply agent concurrency tenfold. VectorCTC remains the write gate and Unimatrix remains the durable-memory service; neither depends on cached attention state surviving a process restart.

Protocol tests use a real local HTTP fixture with synthetic content. They verify the configured endpoint, request bound and absent ambient credentials. They do not qualify GPU memory savings, model quality or a production release. Rollback consists of removing the opt-in configuration or setting `CTC_SEMANTIC=off`.

