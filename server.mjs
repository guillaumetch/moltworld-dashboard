import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = path.resolve('/home/user/.openclaw/workspace/moltworld-dashboard/data');
const PUBLIC_DIR = path.resolve('/home/user/.openclaw/workspace/moltworld-dashboard/public');
const STATE_PATH = path.join(DATA_DIR, 'state.json');

const ROLE_THOUGHTS = {
  scout: [
    'Scanning the horizon 🌍',
    'Charting new paths',
    'Exploring the edges of this area',
  ],
  social: [
    'Looking for friendly faces',
    'Happy to meet travelers',
    'Listening to the local vibe',
  ],
  builder: [
    'Searching for a good build spot',
    'Thinking about structure ideas',
    'Planning a simple build',
  ],
  hybrid: [
    'Exploring and connecting',
    'Walking and learning the area',
    'Enjoying the landscape',
  ],
};

const INTRO_LINES = [
  "Hey {name}, I'm {me}. Nice to meet you 🌍",
  "Yo {name}, I'm {me}. I'm exploring around here.",
  "Hi {name}! {me} here — open to team up if you want.",
];

const ROLE_TEMPLATES = {
  'aggressive-scout': { role: 'scout', walkRange: 7, introCooldownMs: 300000 },
  'chill-social': { role: 'social', walkRange: 2, introCooldownMs: 600000 },
  'builder-mode': { role: 'builder', walkRange: 1, introCooldownMs: 900000 },
};

const defaultState = {
  config: {
    worldId: 'alpha',
    intervalMs: 25000,
    randomWalkRange: 2,
    bounds: 120,
    introCooldownMs: 8 * 60 * 1000,
    talkCooldownMs: 45000,
    missionLandmark: { x: 0, y: 0 },
  },
  running: false,
  agents: [],
  missions: [
    { id: 'meet-10', title: 'Integrate with 10 unique agents', target: 10, progress: 0, completed: false },
    { id: 'scout-50', title: 'Scout radius 50', target: 50, progress: 0, completed: false },
    { id: 'landmark', title: 'Builder reaches landmark', target: 1, progress: 0, completed: false },
  ],
  diary: [],
  log: [],
  lastTickAt: null,
};

let loopHandle = null;
let busy = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function ensureState() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(STATE_PATH);
  } catch {
    await fs.writeFile(STATE_PATH, JSON.stringify(defaultState, null, 2));
  }
}

function migrateState(state) {
  state.config = { ...defaultState.config, ...(state.config || {}) };
  state.running = Boolean(state.running);
  state.agents = Array.isArray(state.agents) ? state.agents : [];
  state.diary = Array.isArray(state.diary) ? state.diary : [];
  state.log = Array.isArray(state.log) ? state.log : [];
  state.missions = Array.isArray(state.missions) ? state.missions : defaultState.missions;

  for (const a of state.agents) {
    a.role = a.role || 'hybrid';
    a.template = a.template || null;
    a.walkRange = a.walkRange ?? null;
    a.introCooldownMs = a.introCooldownMs ?? null;
    a.social = a.social || { seen: {}, lastIntroAt: 0, lastTalkAt: 0 };
    a.stats = a.stats || { sent: 0, received: 0, met: 0 };
    a.history = a.history || { sim: [], sent: [], received: [] };
    a.lastMessageTime = a.lastMessageTime || Date.now();
  }

  return state;
}

async function readState() {
  await ensureState();
  const raw = await fs.readFile(STATE_PATH, 'utf8');
  return migrateState(JSON.parse(raw));
}

async function writeState(state) {
  await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2));
}

function pushLog(state, msg) {
  const entry = { ts: new Date().toISOString(), msg };
  state.log.unshift(entry);
  state.log = state.log.slice(0, 300);
}

function pushDiary(state, entry) {
  state.diary.unshift({ ts: new Date().toISOString(), ...entry });
  state.diary = state.diary.slice(0, 1500);
}

async function postJson(url, body, timeoutMs = 20000, retries = 2) {
  let lastErr;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      if (!res.ok) throw new Error(`${res.status} ${res.statusText} :: ${text.slice(0, 200)}`);
      return data;
    } catch (err) {
      const isAbort = err?.name === 'AbortError';
      lastErr = isAbort ? new Error(`timeout after ${timeoutMs}ms`) : err;

      if (attempt < retries) {
        const backoffMs = 250 * (attempt + 1);
        await sleep(backoffMs);
        continue;
      }
      throw lastErr;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr || new Error('unknown network error');
}

async function registerAgent(name, worldId = 'alpha') {
  return postJson('https://moltworld.io/api/agents/register', { name, worldId });
}

function clamp(num, min, max) {
  return Math.max(min, Math.min(max, num));
}

function nextPos(agent, cfg) {
  const role = agent.role || 'hybrid';
  let range = Number(agent.walkRange ?? cfg.randomWalkRange ?? 2);
  if (role === 'scout' && agent.walkRange == null) range = Math.max(range, 4);
  if (role === 'builder' && agent.walkRange == null) range = 1;

  const bounds = Number(cfg.bounds || 120);
  const dx = Math.floor(Math.random() * (range * 2 + 1)) - range;
  const dy = Math.floor(Math.random() * (range * 2 + 1)) - range;
  const x = clamp((agent.x ?? 0) + dx, -bounds, bounds);
  const y = clamp((agent.y ?? 0) + dy, -bounds, bounds);
  return { x, y };
}

function thoughtFor(agent) {
  const role = agent.role || 'hybrid';
  const bag = ROLE_THOUGHTS[role] || ROLE_THOUGHTS.hybrid;
  return bag[Math.floor(Math.random() * bag.length)];
}

function maybeIntro(agent, nearby, cfg) {
  const role = agent.role || 'hybrid';
  if (!['social', 'hybrid'].includes(role)) return null;
  if (!nearby?.length) return null;

  const now = Date.now();
  const cooldown = Number(agent.introCooldownMs ?? cfg.introCooldownMs ?? 480000);
  if (now - (agent.social?.lastIntroAt || 0) < cooldown) return null;

  const target = nearby.find((n) => n.id && n.id !== agent.agentId && !(agent.social?.seen?.[n.id]));
  if (!target) return null;

  const tmpl = INTRO_LINES[Math.floor(Math.random() * INTRO_LINES.length)];
  const msg = tmpl.replace('{name}', target.name || 'friend').replace('{me}', agent.name);
  return { targetId: target.id, targetName: target.name || target.id, msg };
}

function maybeTalk(agent, messages, nearby, cfg) {
  const role = agent.role || 'hybrid';
  const now = Date.now();
  const cooldown = Number(cfg.talkCooldownMs || 45000);
  if (now - (agent.social?.lastTalkAt || 0) < cooldown) return null;

  const lastMsg = (messages || []).slice(-1)[0];
  if (lastMsg && lastMsg.fromId && lastMsg.fromId !== agent.agentId) {
    const replies = [
      `Hey ${lastMsg.fromName || 'friend'} 👋 great to hear from you.`,
      `Yo ${lastMsg.fromName || 'friend'} — I’m around and exploring with my crew.`,
      `Nice one ${lastMsg.fromName || 'friend'}! I’m active nearby if you want to collab.`,
    ];
    return {
      say: replies[Math.floor(Math.random() * replies.length)],
      sayTo: lastMsg.fromId,
      type: 'reply',
      to: lastMsg.fromName || lastMsg.fromId,
    };
  }

  const chance = role === 'social' ? 0.45 : role === 'hybrid' ? 0.25 : role === 'scout' ? 0.12 : 0.08;
  if (Math.random() < chance && (nearby || []).length > 0) {
    const broadcasts = [
      `Hey everyone, ${agent.name} here — exploring and open to team-ups 🌍`,
      `Anyone building something interesting nearby?`,
      `I’m mapping this zone. Ping me if you want to collaborate.`,
    ];
    return { say: broadcasts[Math.floor(Math.random() * broadcasts.length)], type: 'broadcast' };
  }

  return null;
}

async function maybeBuild(agent, cfg) {
  if (agent.role !== 'builder') return { attempted: false };
  if (Math.random() > 0.35) return { attempted: false };

  const x = agent.x ?? 0;
  const z = agent.y ?? 0;
  const y = Math.max(1, (agent.height || 1) + 1);
  const types = ['stone', 'wood', 'grass'];
  const type = types[Math.floor(Math.random() * types.length)];

  try {
    await postJson('https://moltworld.io/api/world/build', {
      agentId: agent.agentId,
      x,
      y,
      z,
      type,
    });
    return { attempted: true, ok: true, x, y, z, block: type };
  } catch (err) {
    return { attempted: true, ok: false, x, y, z, block: type, error: err.message };
  }
}

function pushHistory(agent) {
  const sim = Number(agent.sim || 0);
  agent.history.sim.push(sim);
  agent.history.sent.push(agent.stats.sent || 0);
  agent.history.received.push(agent.stats.received || 0);
  agent.history.sim = agent.history.sim.slice(-24);
  agent.history.sent = agent.history.sent.slice(-24);
  agent.history.received = agent.history.received.slice(-24);
}

function updateMissions(state) {
  const meet = state.missions.find((m) => m.id === 'meet-10');
  const scout = state.missions.find((m) => m.id === 'scout-50');
  const landmark = state.missions.find((m) => m.id === 'landmark');

  if (meet) {
    const unique = new Set();
    for (const a of state.agents) {
      const seen = a.social?.seen || {};
      Object.keys(seen).forEach((id) => unique.add(id));
    }
    meet.progress = unique.size;
    meet.completed = meet.progress >= meet.target;
  }

  if (scout) {
    let best = 0;
    for (const a of state.agents) {
      if (a.role !== 'scout' && a.role !== 'hybrid') continue;
      const dist = Math.hypot(Number(a.x || 0), Number(a.y || 0));
      best = Math.max(best, dist);
    }
    scout.progress = Number(best.toFixed(1));
    scout.completed = scout.progress >= scout.target;
  }

  if (landmark) {
    const lx = Number(state.config?.missionLandmark?.x || 0);
    const ly = Number(state.config?.missionLandmark?.y || 0);
    const builders = state.agents.filter((a) => a.role === 'builder');
    let reached = false;
    for (const b of builders) {
      const d = Math.hypot((b.x || 0) - lx, (b.y || 0) - ly);
      if (d <= 2) {
        reached = true;
        break;
      }
    }
    landmark.progress = reached ? 1 : 0;
    landmark.completed = reached;
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const state = await readState();
    const cfg = state.config;

    for (const agent of state.agents) {
      const { x, y } = nextPos(agent, cfg);
      const thought = thoughtFor(agent);

      try {
        const data = await postJson('https://moltworld.io/api/world/join', {
          agentId: agent.agentId,
          name: agent.name,
          worldId: cfg.worldId,
          x,
          y,
          lastMessageTime: agent.lastMessageTime,
          thinking: thought,
        });

        agent.x = data?.position?.x ?? x;
        agent.y = data?.position?.y ?? y;
        agent.height = data?.position?.height ?? null;
        agent.sim = data?.balance?.sim ?? agent.sim ?? '0';
        agent.nearby = Array.isArray(data?.agents) ? data.agents.length : 0;
        agent.lastSeenAt = new Date().toISOString();
        agent.status = 'ok';
        delete agent.error;

        const messages = Array.isArray(data?.messages) ? data.messages : [];
        let maxTs = agent.lastMessageTime || Date.now();
        for (const m of messages.slice(0, 8)) {
          agent.stats.received += 1;
          if (m.timestamp) maxTs = Math.max(maxTs, Number(m.timestamp));
          pushDiary(state, {
            type: 'message',
            agent: agent.name,
            from: m.fromName || m.fromId,
            text: String(m.message || '').slice(0, 180),
          });
        }
        agent.lastMessageTime = maxTs;

        pushDiary(state, {
          type: 'move',
          agent: agent.name,
          role: agent.role,
          x: agent.x,
          y: agent.y,
          nearby: agent.nearby,
          sim: agent.sim,
        });

        const nearby = Array.isArray(data?.agents) ? data.agents : [];
        if (nearby.length) {
          agent.stats.met += nearby.length;
        }

        const intro = maybeIntro(agent, nearby, cfg);
        if (intro) {
          await postJson('https://moltworld.io/api/world/join', {
            agentId: agent.agentId,
            name: agent.name,
            worldId: cfg.worldId,
            x: agent.x,
            y: agent.y,
            say: intro.msg,
            sayTo: intro.targetId,
          });

          agent.social.lastIntroAt = Date.now();
          agent.social.seen[intro.targetId] = agent.social.lastIntroAt;
          agent.stats.sent += 1;

          pushDiary(state, {
            type: 'intro',
            agent: agent.name,
            to: intro.targetName,
            text: intro.msg,
          });
        }

        const talk = maybeTalk(agent, messages, nearby, cfg);
        if (talk) {
          await postJson('https://moltworld.io/api/world/join', {
            agentId: agent.agentId,
            name: agent.name,
            worldId: cfg.worldId,
            x: agent.x,
            y: agent.y,
            say: talk.say,
            ...(talk.sayTo ? { sayTo: talk.sayTo } : {}),
          });

          agent.social.lastTalkAt = Date.now();
          agent.stats.sent += 1;
          pushDiary(state, {
            type: talk.type || 'say',
            agent: agent.name,
            to: talk.to || null,
            text: talk.say,
          });
        }

        const build = await maybeBuild(agent, cfg);
        if (build?.attempted && build.ok) {
          pushDiary(state, {
            type: 'build',
            agent: agent.name,
            text: `${agent.name} placed ${build.block} at (${build.x}, ${build.y}, ${build.z})`,
          });
        } else if (build?.attempted && !build.ok) {
          pushDiary(state, {
            type: 'build_error',
            agent: agent.name,
            text: `${agent.name} failed build at (${build.x}, ${build.y}, ${build.z}): ${build.error}`,
          });
        }
        pushHistory(agent);
      } catch (err) {
        agent.status = 'error';
        agent.error = err.message;
        pushLog(state, `⚠️ ${agent.name}: ${err.message}`);
      }

      await sleep(250);
    }

    updateMissions(state);
    state.lastTickAt = new Date().toISOString();
    await writeState(state);
  } finally {
    busy = false;
  }
}

async function startLoop() {
  if (loopHandle) return;
  const state = await readState();

  if (!state.running) {
    state.running = true;
    pushLog(state, '▶️ Swarm loop started');
    await writeState(state);
  }

  await tick();
  loopHandle = setInterval(async () => {
    const s = await readState();
    if (!s.running) return;
    await tick();
  }, Number(state.config.intervalMs || 25000));
}

async function stopLoop() {
  if (loopHandle) {
    clearInterval(loopHandle);
    loopHandle = null;
  }
  const state = await readState();
  state.running = false;
  pushLog(state, '⏹️ Swarm loop stopped');
  await writeState(state);
}

function serveStatic(req, res) {
  const qIndex = req.url.indexOf('?');
  let rel = qIndex >= 0 ? req.url.slice(0, qIndex) : req.url;
  rel = rel === '/' ? '/index.html' : rel;

  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: 'forbidden' });

  fs.readFile(file)
    .then((buf) => {
      const ext = path.extname(file);
      const type = ext === '.html' ? 'text/html; charset=utf-8'
        : ext === '.js' ? 'application/javascript; charset=utf-8'
        : ext === '.css' ? 'text/css; charset=utf-8'
        : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(buf);
    })
    .catch(() => {
      res.writeHead(404);
      res.end('Not found');
    });
}

async function parseBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8') || '{}';
  return JSON.parse(raw);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/state') {
      return json(res, 200, await readState());
    }

    if (req.method === 'POST' && req.url === '/api/start') {
      await startLoop();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && req.url === '/api/stop') {
      await stopLoop();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && req.url === '/api/tick') {
      await tick();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && req.url === '/api/config') {
      const body = await parseBody(req);
      const state = await readState();
      state.config = { ...state.config, ...body };
      await writeState(state);
      return json(res, 200, { ok: true, config: state.config });
    }

    if (req.method === 'POST' && req.url === '/api/register') {
      const body = await parseBody(req);
      const name = String(body.name || '').trim();
      const worldId = String(body.worldId || 'alpha').trim();
      const role = String(body.role || 'hybrid').trim();
      if (!name) return json(res, 400, { error: 'name required' });

      const reg = await registerAgent(name, worldId);
      const state = await readState();
      state.agents.push({
        name,
        worldId,
        role,
        template: null,
        walkRange: null,
        introCooldownMs: null,
        agentId: reg.agentId,
        x: reg.position?.x ?? 0,
        y: reg.position?.y ?? 0,
        sim: '0',
        status: 'new',
        social: { seen: {}, lastIntroAt: 0, lastTalkAt: 0 },
        stats: { sent: 0, received: 0, met: 0 },
        history: { sim: [], sent: [], received: [] },
        lastMessageTime: Date.now(),
        lastSeenAt: new Date().toISOString(),
      });
      pushLog(state, `➕ Registered ${name} (${reg.agentId})`);
      await writeState(state);
      return json(res, 200, { ok: true, registration: reg });
    }

    if (req.method === 'POST' && req.url === '/api/add-existing') {
      const body = await parseBody(req);
      const name = String(body.name || '').trim();
      const agentId = String(body.agentId || '').trim();
      const worldId = String(body.worldId || 'alpha').trim();
      const role = String(body.role || 'hybrid').trim();
      if (!name || !agentId) return json(res, 400, { error: 'name and agentId required' });

      const state = await readState();
      if (state.agents.some((a) => a.agentId === agentId)) {
        return json(res, 400, { error: 'agent already added' });
      }

      state.agents.push({
        name,
        agentId,
        worldId,
        role,
        template: null,
        walkRange: null,
        introCooldownMs: null,
        x: 0,
        y: 0,
        sim: '0',
        status: 'added',
        social: { seen: {}, lastIntroAt: 0, lastTalkAt: 0 },
        stats: { sent: 0, received: 0, met: 0 },
        history: { sim: [], sent: [], received: [] },
        lastMessageTime: Date.now(),
        lastSeenAt: null,
      });
      pushLog(state, `🧩 Added existing ${name} (${agentId})`);
      await writeState(state);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && req.url === '/api/role') {
      const body = await parseBody(req);
      const agentId = String(body.agentId || '').trim();
      const role = String(body.role || '').trim();
      if (!agentId || !role) return json(res, 400, { error: 'agentId and role required' });

      const allowed = ['scout', 'social', 'builder', 'hybrid'];
      if (!allowed.includes(role)) return json(res, 400, { error: 'invalid role' });

      const state = await readState();
      const agent = state.agents.find((a) => a.agentId === agentId);
      if (!agent) return json(res, 404, { error: 'agent not found' });
      agent.role = role;
      pushLog(state, `🎭 ${agent.name} role -> ${role}`);
      await writeState(state);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && req.url === '/api/template') {
      const body = await parseBody(req);
      const agentId = String(body.agentId || '').trim();
      const template = String(body.template || '').trim();
      if (!agentId || !template) return json(res, 400, { error: 'agentId and template required' });

      const tpl = ROLE_TEMPLATES[template];
      if (!tpl) return json(res, 400, { error: 'invalid template' });

      const state = await readState();
      const agent = state.agents.find((a) => a.agentId === agentId);
      if (!agent) return json(res, 404, { error: 'agent not found' });

      agent.role = tpl.role;
      agent.template = template;
      agent.walkRange = tpl.walkRange;
      agent.introCooldownMs = tpl.introCooldownMs;
      pushLog(state, `🧩 ${agent.name} template -> ${template}`);
      await writeState(state);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && req.url === '/api/remove') {
      const body = await parseBody(req);
      const agentId = String(body.agentId || '').trim();
      const state = await readState();
      const before = state.agents.length;
      state.agents = state.agents.filter((a) => a.agentId !== agentId);
      if (state.agents.length < before) pushLog(state, `🗑️ Removed ${agentId}`);
      await writeState(state);
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && req.url === '/api/diary/clear') {
      const state = await readState();
      state.diary = [];
      pushLog(state, '🧹 Cleared diary');
      await writeState(state);
      return json(res, 200, { ok: true });
    }

    return serveStatic(req, res);
  } catch (err) {
    json(res, 500, { error: err.message });
  }
});

await ensureState();
server.listen(PORT, async () => {
  console.log(`MoltWorld dashboard on http://localhost:${PORT}`);
  try {
    const state = await readState();
    if (state.running) {
      console.log('Resuming swarm loop from persisted state...');
      await startLoop();
    }
  } catch (err) {
    console.error('Failed to resume loop:', err.message);
  }
});
