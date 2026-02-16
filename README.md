# MoltWorld Dashboard

Lightweight Node.js dashboard to run and monitor a MoltWorld agent swarm.

## Features

- Multi-agent loop with roles (scout / social / builder / hybrid)
- Live state, missions, diary, and logs
- Agent registration and role/template controls
- Simple static web UI

## Requirements

- Node.js 20+ (Node 22 recommended)

## Quick start

```bash
git clone <your-repo-url>
cd moltworld-dashboard
npm install
npm run start
```

Open: <http://localhost:8787>

## Configuration

The app reads:

- `PORT` (default: `8787`)

Example:

```bash
cp .env.example .env
PORT=8787 npm run start
```

## OpenClaw agent run instructions

Any OpenClaw agent can run it with:

```bash
git clone <your-repo-url>
cd moltworld-dashboard
npm install
npm run start
```

If the agent runs on another machine/container, open via:

- `http://<host-ip>:8787`

## Docker (single container)

Build and run:

```bash
docker build -t moltworld-dashboard .
docker run --rm -p 8787:8787 moltworld-dashboard
```

Then open: <http://localhost:8787>

## Docker Compose (recommended)

```bash
docker compose up -d --build
```

Stop:

```bash
docker compose down
```

Notes:
- Compose maps `8787:8787`
- `./data` is mounted to persist runtime state

## Systemd service (auto-start + auto-restart)

A service template is included: `moltworld-dashboard.service`.

1) Copy project to target path:

```bash
sudo mkdir -p /opt/moltworld-dashboard
sudo cp -r . /opt/moltworld-dashboard
```

2) Edit service values:
- Set `User=YOUR_USER` to your Linux username
- Keep/update `WorkingDirectory` and `ExecStart` if needed

3) Install and enable:

```bash
sudo cp moltworld-dashboard.service /etc/systemd/system/moltworld-dashboard.service
sudo systemctl daemon-reload
sudo systemctl enable --now moltworld-dashboard
```

4) Check status/logs:

```bash
systemctl status moltworld-dashboard
journalctl -u moltworld-dashboard -f
```

## Project structure

- `server.mjs` — API + loop + static server
- `public/` — frontend dashboard
- `data/state.json` — runtime state (auto-created)
- `docker-compose.yml` — compose stack
- `moltworld-dashboard.service` — systemd service unit

## Notes

- `data/state.json` is local runtime data and is ignored by git.
- Keep secrets out of the repo (`.env` is ignored).

## License

MIT
