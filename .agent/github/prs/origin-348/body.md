---
repo: arniwesth/motoko_agent
pr: 348
branch: feat/sandbox-local-model
ticket: null
title: "feat(sandbox): relay one host port to the agent for a local model server"
---

## Summary

Motoko in the agent sandbox cannot use a local OpenAI-compatible model server on the host, such as omlx on `127.0.0.1:9931`. The agent sits on an internal-only network, and the egress proxy refuses every private range, the container host included. This adds `model-relay`, a socat sidecar built like `ovis-relay`. It forwards `model-relay:9931` to one host port (`LOCAL_MODEL_HOST_PORT`, default 9931). The proxy's private-range deny is unchanged.

**This widens the sandbox boundary on purpose.** Every process in the agent container can reach that one host port, which means the model server's whole API, admin routes included if it has any. Nothing else on the host is reachable through the relay, and the agent cannot redirect it. The README says how to close it.

## Changes

- `docker-compose.yml`: new `model-relay` service. It uses the same pinned image and hardening as `ovis-relay` (non-root, read-only, all capabilities dropped, `no-new-privileges`) and adds `extra_hosts: host-gateway` for plain Docker Engine. `model-relay` is added to the agent's `NO_PROXY`/`no_proxy`, because the proxy would refuse it as a private destination.
- `checks/r9-container.sh`: leg 8 asserts that `model-relay` is in `NO_PROXY`/`no_proxy`. It reports, without asserting, whether a server answers behind the relay.
- Sandbox `README.md`: a new section, *A model server on the host*, covering the profile keys, the recreate step, what the relay opens and how to close it. The egress-boundary design paragraph names the exception.
- `docs/running.md`: the "One way out" bullet names the exception.

## Governing docs

None under `.agent/projects/`. The design record for this profile is `.devcontainer/agent_sandbox/README.md`, which this PR updates.

## Predicted outcome

After `agent.sh stop` and `agent.sh` on the host, this should hold in the agent container:
- `curl http://model-relay:9931/v1/models` lists omlx's models.
- `PROFILE=omlx make run` (with `openai_base_url: http://model-relay:9931/v1`) talks to the model.
- `agent.sh check` passes legs 6 and 7 unchanged, and leg 8 passes.

If the relay cannot reach a server bound only to the Mac's loopback, leg 8's report shows it, and the fix is to bind the server to all interfaces.

## Test evidence

- Inside the current sandbox, before the change: `127.0.0.1:9931`, `host.orb.internal:9931` and `host.docker.internal:9931` are all unreachable. Without the proxy the connection gets no answer. Through the proxy it gets a Squid error page.
- AILANG accepts `OPENAI_BASE_URL` without an API key (`cmd/ailang/exec.go`, the "custom unauthenticated endpoint" path).
- The compose file parses as YAML (services: `agent`, `ovis-relay`, `model-relay`, `egress-proxy`), and `bash -n checks/r9-container.sh` is clean.
- **Not run:** `docker compose config`, bringing the stack up, and `agent.sh check`. There is no Docker inside the sandbox, so these need an operator run from the host before merge.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
