# agent-tracer

Self-hostable viewer for coding-agent traces from Claude Code, Codex, Grok Build, OpenCode (v2), Cursor and Muse Code. 

## Run it

```sh
AGENT_TRACER_TOKEN=$(openssl rand -hex 24) VIEW_PASSWORD=... docker compose up -d --build
```

## Upload traces

From any machine with Node 22.13+:

```sh
export AGENT_TRACER_TOKEN=...   # the token you set on the server
curl -fsSL https://<your-server>/push | sh
curl -fsSL https://<your-server>/push | sh -s -- --harness cc,opencode --since 7d
```

Pushes are incremental — re-running only uploads new or changed sessions.

## Configuration

| Env | Default |
|---|---|
| `AGENT_TRACER_TOKEN` | required |
| `VIEW_PASSWORD` | `AGENT_TRACER_TOKEN` |
| `MONGODB_URL` | `mongodb://localhost:27017/agent_tracer` |
| `PORT` | `3000` |

## Deploy elsewhere

Deploy the `Dockerfile` anywhere Docker runs (Fly.io, Railway, Render, etc.), point `MONGODB_URL` at MongoDB Atlas or a Mongo service on the same platform, and set `AGENT_TRACER_TOKEN`. 

## Development

```sh
docker compose up -d mongo
npm install
AGENT_TRACER_TOKEN=dev npm run dev
```
