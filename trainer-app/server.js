#!/usr/bin/env node
/**
 * AI Engineering Trainer Studio Server (Zero npm dependencies, Node.js 22+)
 *
 * Dual-mode backend:
 *  - Local / Self-Hosted (default): proxies chat & script generation to n8n + Ollama
 *  - Free Cloud Mode (LLM_API_KEY set): runs the adaptive training state machine &
 *    video script generator directly via any OpenAI-compatible API (Groq, Gemini, OpenRouter)
 *
 * Also runs the local Python + ffmpeg HD explainer video engine and streams MP4s with Range support.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const store = require('./store');

const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE || '';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT_DIR = __dirname;
const REPO_DIR = path.resolve(ROOT_DIR, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const VIDEOS_DIR = path.join(ROOT_DIR, 'videos');
const VIDEO_DIR = path.join(REPO_DIR, 'video-engine');
const VIDEO_VENV_BIN = path.join(VIDEO_DIR, '.venv', 'bin');
const VIDEO_SCRIPT = path.join(VIDEO_DIR, 'generate_video.py');

const DEFAULT_N8N_CHAT_URL =
  process.env.N8N_CHAT_WEBHOOK || 'http://127.0.0.1:5678/webhook/trainer-chat';
const DEFAULT_N8N_SCRIPT_URL =
  process.env.N8N_SCRIPT_WEBHOOK || 'http://127.0.0.1:5678/webhook/trainer-video-script';
const DEFAULT_OLLAMA_URL =
  process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_MODEL =
  process.env.OLLAMA_MODEL || 'qwen2.5:7b';

// Optional OpenAI-compatible Cloud LLM (Groq / OpenRouter / Gemini free tier)
const LLM_MODE = String(process.env.LLM_MODE || 'auto').toLowerCase(); // auto | n8n | cloud
const LLM_API_BASE = (process.env.LLM_API_BASE || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'openai/gpt-oss-120b';

fs.mkdirSync(VIDEOS_DIR, { recursive: true });

const EXTRA_PATH = `${VIDEO_VENV_BIN}:/opt/homebrew/bin:/usr/local/bin`;
const CHILD_ENV = {
  ...process.env,
  PATH: `${EXTRA_PATH}:${process.env.PATH || ''}`,
};

const jobs = new Map();
const cloudSessions = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.ico': 'image/x-icon',
};

const INSTALL_HINT =
  'python3 -m venv ./video-engine/.venv && ./video-engine/.venv/bin/pip install -r ./video-engine/requirements.txt';

function findBinary(name, candidates = []) {
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    return execFileSync('which', [name], { env: CHILD_ENV, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

function getPythonBin() {
  return findBinary('python3', [
    path.join(VIDEO_VENV_BIN, 'python3'),
    path.join(VIDEO_VENV_BIN, 'python'),
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ]);
}

function checkPythonModule(pythonBin, moduleName) {
  if (!pythonBin) return false;
  try {
    execFileSync(pythonBin, ['-c', `import ${moduleName}`], { env: CHILD_ENV, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function detectCapabilities() {
  const pythonBin = getPythonBin();
  const ffmpegBin = findBinary('ffmpeg', ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']);
  const edgeTtsBin = findBinary('edge-tts', [
    path.join(VIDEO_VENV_BIN, 'edge-tts'),
    '/opt/homebrew/bin/edge-tts',
    '/usr/local/bin/edge-tts',
  ]);
  const sayBin = findBinary('say', ['/usr/bin/say']);
  const hasPillow = checkPythonModule(pythonBin, 'PIL');
  const mp4Ready = Boolean(ffmpegBin && pythonBin && hasPillow);
  return {
    pythonBin,
    ffmpegBin,
    edgeTtsBin,
    sayBin,
    hasPillow,
    hasEdgeTts: Boolean(edgeTtsBin),
    hasMacSay: Boolean(sayBin),
    mp4Ready,
  };
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 120000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- OpenAI-Compatible Cloud LLM Helper ---------------- */
async function callCloudLlm(messages, { temperature = 0.4, jsonMode = false } = {}) {
  if (!LLM_API_KEY) throw new Error('LLM_API_KEY is not configured.');
  const payload = {
    model: LLM_MODEL,
    messages,
    temperature,
  };
  if (jsonMode) {
    payload.response_format = { type: 'json_object' };
  }
  const res = await fetchWithTimeout(`${LLM_API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${LLM_API_KEY}`,
    },
    body: JSON.stringify(payload),
  }, 90000);

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Cloud LLM HTTP ${res.status}: ${text.slice(0, 240)}`);
  }
  const data = JSON.parse(text);
  return data?.choices?.[0]?.message?.content || '';
}

/* ---------------- Standalone Cloud State Machine ---------------- */
function getOrCreateCloudSession(sessionId, cfg = {}, hydrate = null, history = null) {
  if (!cloudSessions.has(sessionId)) {
    const modulesCount = Number(cfg.modulesCount) || 3;
    const base = {
      sessionId,
      phase: 'onboarding',
      topic: '',
      role: '',
      level: '',
      diagnosticScore: null,
      diagnosticAsked: 0,
      diagnosticTotal: Number(cfg.diagnosticQuestions) || 5,
      diagnosticPending: false,
      weakAreas: [],
      strengths: [],
      planSummary: '',
      modules: [],
      currentModule: 0,
      totalModules: modulesCount,
      postScore: null,
      postAsked: 0,
      postTotal: Number(cfg.postAssessmentQuestions) || 5,
      postPending: false,
      passed: false,
      attempts: 0,
      history: [],
    };
    // Re-hydrate from browser localStorage if server slept/restarted (e.g., Render Free)
    if (hydrate && typeof hydrate === 'object') {
      if (hydrate.phase) base.phase = String(hydrate.phase);
      if (hydrate.topic) base.topic = String(hydrate.topic);
      if (hydrate.level) base.level = String(hydrate.level);
      if (hydrate.diagnosticScore !== null && hydrate.diagnosticScore !== undefined) {
        base.diagnosticScore = Number(hydrate.diagnosticScore);
      }
      if (hydrate.diagnosticAsked != null) base.diagnosticAsked = Number(hydrate.diagnosticAsked) || 0;
      if (Array.isArray(hydrate.weakAreas)) base.weakAreas = hydrate.weakAreas.map(String);
      if (Array.isArray(hydrate.modules)) base.modules = hydrate.modules.map(String);
      if (hydrate.currentModule != null) base.currentModule = Number(hydrate.currentModule) || 0;
      if (hydrate.totalModules) base.totalModules = Number(hydrate.totalModules) || modulesCount;
      if (hydrate.postScore !== null && hydrate.postScore !== undefined) {
        base.postScore = Number(hydrate.postScore);
      }
      if (hydrate.postAsked != null) base.postAsked = Number(hydrate.postAsked) || 0;
      if (typeof hydrate.passed === 'boolean') base.passed = hydrate.passed;
    }
    if (Array.isArray(history) && history.length) {
      base.history = history
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .slice(-14)
        .map((m) => ({ role: m.role, content: m.content }));
    }
    cloudSessions.set(sessionId, base);
  }
  return cloudSessions.get(sessionId);
}

function buildCloudSystemPrompt(state, passingScore = 80, assignedContext = null) {
  const snap = JSON.stringify({
    phase: state.phase,
    topic: state.topic,
    level: state.level,
    diagnosticScore: state.diagnosticScore,
    diagnosticAsked: state.diagnosticAsked,
    weakAreas: state.weakAreas,
    currentModule: state.currentModule,
    totalModules: state.totalModules,
    postScore: state.postScore,
    postAsked: state.postAsked,
  });

  let syllabusBlock = '';
  if (assignedContext && assignedContext.syllabus) {
    const { syllabus, assignment, progress } = assignedContext;
    const modList = (syllabus.modules || [])
      .map((m) => `Day ${m.dayTarget}: ${m.title} — ${m.objective}`)
      .join('\n  ');
    const nextTarget = (progress?.dailyTargets || []).find((t) => !t.completed);
    syllabusBlock = `
ASSIGNED SYLLABUS (FOLLOW THIS CURRICULUM STRICTLY):
- Title: ${syllabus.title}
- Target Level: ${syllabus.targetLevel} | Duration: ${syllabus.totalDays} day(s) | Passing Score: ${assignment.passingScore || syllabus.passingScore}%
- Frequent Test Cadence: ${assignment.testFrequency || 'daily'} | Daily Goal: ${assignment.dailyMinutes || 30} min/day
- Modules:
  ${modList}
${nextTarget ? `- Learner's Current Daily Target: Day ${nextTarget.day} (${nextTarget.date}) — ${nextTarget.goal}` : '- All daily targets completed!'}
FREQUENT TEST RULE:
- Whenever the learner asks for a "quick test", "daily test", or "module quiz" (regardless of phase), run a concise 3-question test on the current module/weak areas (or grade their answers if they just replied to one).
- Once graded, report their score (0-100) and append:
  <!--STATE:{"event":"QUIZ_COMPLETE","quizType":"daily_check","score":80,"summary":"brief takeaway"}-->
`;
  }

  let instr = '';
  if (state.phase === 'onboarding') {
    instr = `CURRENT PHASE: ONBOARDING
- If the learner has NOT named a technical topic yet, greet them briefly and ask what engineering topic they want to learn. No marker.
- If they HAVE named a topic, acknowledge it and immediately ask Diagnostic Question 1 of ${state.diagnosticTotal} (single question, scenario/reasoning-focused). Emit:
<!--STATE:{"event":"TOPIC_SET","topic":"<Topic>","role":""}-->`;
  } else if (state.phase === 'diagnostic') {
    const currentQ = state.diagnosticAsked + 1;
    if (currentQ >= state.diagnosticTotal) {
      instr = `CURRENT PHASE: DIAGNOSTIC PROBING (FINAL Q${currentQ}/${state.diagnosticTotal})
Give 1-2 sentence feedback, then output Diagnostic Summary (score 0-100, level Beginner/Intermediate/Advanced, strengths, 2-3 weak areas) + tailored ${state.totalModules}-module Training Plan. Ask if ready to start Module 1. Emit:
<!--STATE:{"event":"DIAGNOSTIC_COMPLETE","level":"Beginner|Intermediate|Advanced","score":65,"strengths":["..."],"weakAreas":["..."],"planSummary":"...","modules":["Module 1: ...","Module 2: ...","Module 3: ..."]}-->`;
    } else {
      instr = `CURRENT PHASE: ADAPTIVE DIAGNOSTIC PROBING (Answering Q${currentQ}/${state.diagnosticTotal})
React specifically to their reasoning (1-2 sentences), then ask Question ${currentQ + 1} of ${state.diagnosticTotal} adapting difficulty based on their answer. Emit:
<!--STATE:{"event":"DIAGNOSTIC_PROGRESS","answered":${currentQ}}-->`;
    }
  } else if (state.phase === 'planning') {
    instr = `CURRENT PHASE: TRAINING PLAN REVIEW (Modules: ${state.modules.join(' | ')})
If they confirm readiness, deliver Module 1 in full (concept, code/config example, pitfall, mini-check question) and remind them to open Video Studio to generate the narrated explainer video. Emit:
<!--STATE:{"event":"START_TRAINING"}-->`;
  } else if (state.phase === 'training') {
    const activeNum = Math.min(state.currentModule + 1, state.totalModules);
    const isFinal = activeNum >= state.totalModules;
    instr = isFinal
      ? `CURRENT PHASE: TRAINING (Final Module ${activeNum}/${state.totalModules}). On mini-check answer/completion, give feedback, congratulate them, and ask Post-Assessment Q1/${state.postTotal}. Emit: <!--STATE:{"event":"TRAINING_COMPLETE","completedModule":${state.totalModules}}-->`
      : `CURRENT PHASE: TRAINING (Active Module ${activeNum}/${state.totalModules}). If answering a follow-up question, answer without advancing. On mini-check answer/completion, give feedback and deliver Module ${activeNum + 1} (${state.modules[activeNum] || ''}). Emit: <!--STATE:{"event":"MODULE_COMPLETE","completedModule":${activeNum}}-->`;
  } else if (state.phase === 'post_assessment') {
    const currentQ = state.postAsked + 1;
    if (currentQ >= state.postTotal) {
      instr = `CURRENT PHASE: POST-ASSESSMENT (FINAL Q${currentQ}/${state.postTotal}, passing ${passingScore}%). Grade honestly (0-100), show Mastery Report (Diagnostic ${state.diagnosticScore}% vs Post-Assessment score), and emit:
<!--STATE:{"event":"POST_ASSESSMENT_COMPLETE","score":85,"remainingWeakAreas":["..."]}-->`;
    } else {
      instr = `CURRENT PHASE: POST-ASSESSMENT (Answering Q${currentQ}/${state.postTotal}). Give brief feedback and ask Q${currentQ + 1}/${state.postTotal}. Emit:
<!--STATE:{"event":"POST_PROGRESS","answered":${currentQ}}-->`;
    }
  } else {
    instr = `CURRENT PHASE: COMPLETED (Diagnostic ${state.diagnosticScore}%, Post ${state.postScore}%). Answer follow-ups or restart assessment if asked. On retake emit: <!--STATE:{"event":"RETAKE_ASSESSMENT"}-->`;
  }

  return `You are a Senior Engineering Trainer & Interactive Mentor.
CURRENT LEARNER STATE: ${snap}
${syllabusBlock}
${instr}
RULES: Clean Markdown, fenced code blocks with language tags, concise & encouraging. Never mention internal phase names or markers. Put any marker on the very last line by itself.`;
}

function applyStateMarker(state, rawOutput, passingScore = 80) {
  let event = null;
  let data = null;
  const m = rawOutput.match(/<!--\s*STATE\s*:\s*(\{[\s\S]*?\})\s*-->/i);
  if (m && m[1]) {
    try {
      data = JSON.parse(m[1]);
      event = data.event || null;
    } catch {}
  }
  const clean = rawOutput.replace(/<!--\s*STATE\s*:[\s\S]*?-->/gi, '').trim();
  let isComplete = false;

  if (event && data) {
    switch (event) {
      case 'TOPIC_SET':
        if (data.topic) state.topic = String(data.topic);
        state.phase = 'diagnostic';
        state.diagnosticAsked = 0;
        state.diagnosticPending = true;
        break;
      case 'DIAGNOSTIC_PROGRESS':
        state.diagnosticAsked = Math.max(state.diagnosticAsked, Number(data.answered) || state.diagnosticAsked + 1);
        break;
      case 'DIAGNOSTIC_COMPLETE':
        state.phase = 'planning';
        state.diagnosticAsked = state.diagnosticTotal;
        state.level = data.level || state.level;
        if (data.score != null) state.diagnosticScore = Math.max(0, Math.min(100, Math.round(Number(data.score))));
        if (Array.isArray(data.strengths)) state.strengths = data.strengths.map(String);
        if (Array.isArray(data.weakAreas)) state.weakAreas = data.weakAreas.map(String);
        if (Array.isArray(data.modules) && data.modules.length) {
          state.modules = data.modules.map(String);
          state.totalModules = state.modules.length;
        }
        state.currentModule = 0;
        break;
      case 'START_TRAINING':
        state.phase = 'training';
        state.currentModule = 0;
        break;
      case 'MODULE_COMPLETE':
        state.currentModule = Math.min(Number(data.completedModule) || state.currentModule + 1, state.totalModules);
        break;
      case 'TRAINING_COMPLETE':
        state.currentModule = state.totalModules;
        state.phase = 'post_assessment';
        state.postAsked = 0;
        break;
      case 'POST_PROGRESS':
        state.postAsked = Math.max(state.postAsked, Number(data.answered) || state.postAsked + 1);
        break;
      case 'POST_ASSESSMENT_COMPLETE':
        state.phase = 'completed';
        state.postAsked = state.postTotal;
        state.postScore = Math.max(0, Math.min(100, Math.round(Number(data.score) || 0)));
        state.passed = state.postScore >= passingScore;
        state.attempts += 1;
        if (Array.isArray(data.remainingWeakAreas)) state.weakAreas = data.remainingWeakAreas.map(String);
        isComplete = true;
        break;
      case 'RETAKE_ASSESSMENT':
        state.phase = 'post_assessment';
        state.postAsked = 0;
        break;
      case 'QUIZ_COMPLETE':
        // Keeps current phase; score recorded via store.syncProgressFromChat
        break;
      default:
        break;
    }
  }

  const quizScore =
    event === 'QUIZ_COMPLETE' && data?.score != null
      ? Math.max(0, Math.min(100, Math.round(Number(data.score))))
      : null;

  const scoreDelta =
    state.postScore !== null && state.diagnosticScore !== null ? state.postScore - state.diagnosticScore : null;
  return {
    output: clean || 'Please try again.',
    sessionId: state.sessionId,
    phase: state.phase,
    event,
    topic: state.topic,
    level: state.level,
    diagnosticScore: state.diagnosticScore,
    diagnosticAsked: state.diagnosticAsked,
    diagnosticTotal: state.diagnosticTotal,
    weakAreas: state.weakAreas,
    strengths: state.strengths,
    modules: state.modules,
    currentModule: state.currentModule,
    activeModule: Math.min(state.currentModule + 1, state.totalModules),
    totalModules: state.totalModules,
    postScore: state.postScore,
    postAsked: state.postAsked,
    postTotal: state.postTotal,
    passed: state.passed,
    scoreDelta,
    quizScore,
    quizType: data?.quizType || 'daily_check',
    quizSummary: data?.summary || '',
    isComplete,
    attempts: state.attempts,
    completedAt: isComplete ? new Date().toISOString() : null,
  };
}

async function handleCloudChat(sessionId, chatInput, cfg, hydrate = null, history = null, assignedContext = null) {
  const lower = chatInput.trim().toLowerCase();
  if (lower === '/reset' || lower === 'reset' || lower === 'start over') {
    cloudSessions.delete(sessionId);
    const fresh = getOrCreateCloudSession(sessionId, cfg);
    return applyStateMarker(fresh, 'Session reset! Which engineering topic would you like to master today?');
  }
  const state = getOrCreateCloudSession(sessionId, cfg, hydrate, history);
  if (assignedContext?.syllabus && !state.topic) {
    state.topic = assignedContext.syllabus.topic || assignedContext.syllabus.title;
    state.modules = (assignedContext.syllabus.modules || []).map((m) => m.title);
    state.totalModules = state.modules.length || state.totalModules;
    if (state.phase === 'onboarding') state.phase = 'diagnostic';
  }
  if (lower === '/status') {
    return applyStateMarker(
      state,
      `### Training Progress\n- **Topic:** ${state.topic || 'Not selected'}\n- **Level:** ${state.level || 'Pending'}\n- **Diagnostic:** ${state.diagnosticScore ?? 'Pending'}\n- **Modules:** ${state.currentModule}/${state.totalModules}\n- **Post-Score:** ${state.postScore ?? 'Pending'}`
    );
  }
  const passThreshold = Number(assignedContext?.assignment?.passingScore || cfg?.passingScore) || 80;
  const sys = buildCloudSystemPrompt(state, passThreshold, assignedContext);
  const messages = [{ role: 'system', content: sys }, ...state.history.slice(-16), { role: 'user', content: chatInput }];
  const rawReply = await callCloudLlm(messages, { temperature: 0.4 });
  const result = applyStateMarker(state, rawReply, passThreshold);
  state.history.push({ role: 'user', content: chatInput }, { role: 'assistant', content: result.output });
  return result;
}

/* ---------------- Storyboard Script Generators ---------------- */
function buildScriptPrompt(payload) {
  const topic = payload.topic || 'Engineering Fundamentals';
  const level = payload.level || 'Intermediate';
  const moduleTitle = payload.moduleTitle || 'Module 1: Core Concepts';
  const moduleNumber = Number(payload.moduleNumber) || 1;
  const totalModules = Number(payload.totalModules) || 3;
  const weakAreas = Array.isArray(payload.weakAreas) ? payload.weakAreas.join(', ') : '';

  return `You are an expert technical video scriptwriter and Staff Engineer.
Create a concise, engaging 5-scene narrated explainer video storyboard for an engineering lesson.

LESSON DETAILS:
- Topic: ${topic}
- Learner Level: ${level}
- Module ${moduleNumber} of ${totalModules}: ${moduleTitle}
- Weak Areas to Address: ${weakAreas || 'Practical mastery & mental models'}

RETURN ONLY VALID JSON matching this schema:
{
  "title": "${moduleTitle}",
  "subtitle": "Short engaging subtitle",
  "durationEstimate": "2 min",
  "scenes": [
    {
      "title": "Scene title (3-6 words)",
      "badge": "INTRO | CONCEPT | ARCHITECTURE | EXAMPLE | PITFALL | RECAP",
      "bullets": ["Short point 1", "Short point 2", "Short point 3"],
      "codeLang": "bash | yaml | python | sql | text",
      "codeSnippet": "Concise 3-6 line real example or empty string",
      "diagramSteps": ["Step 1", "Step 2", "Step 3"],
      "narration": "Natural spoken voiceover script (2-3 clear sentences, no markdown or emojis)",
      "takeaway": "Single punchy takeaway sentence"
    }
  ]
}
Rules: Exactly 5 scenes (INTRO, CONCEPT, EXAMPLE, PITFALL, RECAP). Keep bullets under 12 words.`;
}

async function generateScriptViaOllamaDirect(ollamaUrl, model, payload) {
  const res = await fetchWithTimeout(`${ollamaUrl.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model || DEFAULT_OLLAMA_MODEL,
      stream: false,
      format: 'json',
      options: { temperature: 0.3 },
      messages: [{ role: 'user', content: buildScriptPrompt(payload) }],
    }),
  }, 120000);
  if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
  const data = await res.json();
  return JSON.parse(data?.message?.content || '{}');
}

function buildFallbackStoryboard(payload) {
  const topic = payload.topic || 'Engineering';
  const level = payload.level || 'Intermediate';
  const moduleTitle = payload.moduleTitle || 'Module 1: Core Concepts';
  const moduleNumber = Number(payload.moduleNumber) || 1;
  const totalModules = Number(payload.totalModules) || 3;
  const weakAreas = Array.isArray(payload.weakAreas) ? payload.weakAreas.join(', ') : '';

  return {
    title: moduleTitle,
    subtitle: `${topic} — ${level} Explainer`,
    durationEstimate: '2 min',
    topic,
    level,
    moduleNumber,
    totalModules,
    scenes: [
      {
        title: moduleTitle,
        badge: 'INTRO',
        bullets: [`Topic: ${topic}`, `Designed for ${level} engineers`, weakAreas ? `Focus: ${weakAreas}` : 'Hands-on production mastery'],
        codeLang: 'text', codeSnippet: '',
        diagramSteps: ['Goal', 'Mental Model', 'Example', 'Mini-Check'],
        narration: `Welcome to module ${moduleNumber} of ${totalModules}: ${moduleTitle}. Let's build a strong mental model tailored for your ${level} level in ${topic}.`,
        takeaway: 'Understand failure boundaries before memorizing syntax.',
      },
      {
        title: 'Core Mental Model',
        badge: 'CONCEPT',
        bullets: ['Separate inputs, control logic, and state', 'Trace the request path end to end', 'Know which layer owns each signal'],
        codeLang: 'text', codeSnippet: '',
        diagramSteps: ['Input', 'Control Plane', 'Data Path', 'Verify'],
        narration: `Break ${topic} down into inputs, control logic, and state. Knowing which layer owns each signal speeds up troubleshooting.`,
        takeaway: 'Clear layer boundaries make debugging predictable.',
      },
      {
        title: 'Practical Engineering Loop',
        badge: 'EXAMPLE',
        bullets: ['Capture baseline state before changing config', 'Make one small reversible change at a time', 'Validate outcomes using direct telemetry'],
        codeLang: 'bash', codeSnippet: '# 1. Capture baseline state\n# 2. Apply minimal change\n# 3. Verify logs, metrics & behavior',
        diagramSteps: ['Observe', 'Change', 'Verify'],
        narration: 'Use a tight observe, change, and verify loop. Capture your baseline, make one reversible change, and verify directly.',
        takeaway: 'Small reversible changes prevent big incidents.',
      },
      {
        title: 'Common Production Pitfall',
        badge: 'PITFALL',
        bullets: ['Skipping baseline checks under pressure', 'Copying configs without understanding defaults', 'Deploying without a rollback plan'],
        codeLang: 'text', codeSnippet: '',
        diagramSteps: ['Guesswork', 'Config Drift', 'Outage'],
        narration: 'Avoid changing production settings on intuition alone. Compare against a baseline and keep a tested rollback ready.',
        takeaway: 'Never deploy a fix you cannot roll back.',
      },
      {
        title: 'Recap & Interactive Check',
        badge: 'RECAP',
        bullets: ['Map inputs, state, and boundaries', 'Follow observe, change, verify every time', 'Answer the mini-check in Coach Chat next'],
        codeLang: 'text', codeSnippet: '',
        diagramSteps: ['Watch', 'Practice', 'Explain Back'],
        narration: `Great job completing ${moduleTitle}. Head back to Coach Chat and answer the mini-check question in your own words.`,
        takeaway: 'Teaching a concept back proves true mastery.',
      },
    ],
  };
}

function normalizeStoryboard(sb, payload) {
  const scenes = Array.isArray(sb?.scenes) ? sb.scenes : [];
  if (!scenes.length) return buildFallbackStoryboard(payload);
  return {
    title: String(sb.title || payload.moduleTitle || 'Lesson Explainer'),
    subtitle: String(sb.subtitle || `${payload.topic || 'Engineering'} — ${payload.level || 'Adaptive'}`),
    durationEstimate: String(sb.durationEstimate || '2 min'),
    topic: String(sb.topic || payload.topic || 'Engineering'),
    level: String(sb.level || payload.level || 'Intermediate'),
    moduleNumber: Number(sb.moduleNumber || payload.moduleNumber || 1),
    totalModules: Number(sb.totalModules || payload.totalModules || 3),
    scenes: scenes.slice(0, 6).map((s, idx) => ({
      title: String(s.title || `Scene ${idx + 1}`),
      badge: String(s.badge || 'CONCEPT').toUpperCase(),
      bullets: Array.isArray(s.bullets) ? s.bullets.map(String).slice(0, 4) : [],
      codeLang: String(s.codeLang || 'text'),
      codeSnippet: String(s.codeSnippet || ''),
      diagramSteps: Array.isArray(s.diagramSteps) ? s.diagramSteps.map(String).slice(0, 5) : [],
      narration: String(s.narration || s.title || ''),
      takeaway: String(s.takeaway || ''),
    })),
  };
}

/* ---------------- HTTP Handlers ---------------- */
async function handleHealth(res) {
  const caps = detectCapabilities();
  let n8nUp = false;
  let ollamaUp = false;
  let models = [];

  if (LLM_MODE !== 'cloud') {
    const n8nOrigin = new URL(DEFAULT_N8N_CHAT_URL).origin;
    try {
      const r = await fetchWithTimeout(`${n8nOrigin}/healthz`, {}, 2000);
      n8nUp = r.ok;
    } catch {
      try {
        const r2 = await fetchWithTimeout(n8nOrigin, {}, 2000);
        n8nUp = r2.status < 500;
      } catch {
        n8nUp = false;
      }
    }

    try {
      const r = await fetchWithTimeout(`${DEFAULT_OLLAMA_URL}/api/tags`, {}, 2000);
      if (r.ok) {
        ollamaUp = true;
        const data = await r.json();
        models = (data.models || []).map((m) => m.name);
      }
    } catch {
      ollamaUp = false;
    }
  }

  const cloudConfigured = Boolean(LLM_API_KEY);
  const activeMode =
    LLM_MODE === 'cloud' || (!n8nUp && cloudConfigured)
      ? 'cloud-llm'
      : n8nUp
      ? 'n8n+ollama'
      : 'offline';

  sendJson(res, 200, {
    ok: true,
    activeMode,
    services: {
      n8n: { up: n8nUp || (activeMode === 'cloud-llm'), url: activeMode === 'cloud-llm' ? LLM_API_BASE : DEFAULT_N8N_CHAT_URL },
      ollama: {
        up: ollamaUp || (activeMode === 'cloud-llm'),
        url: activeMode === 'cloud-llm' ? LLM_API_BASE : DEFAULT_OLLAMA_URL,
        models: activeMode === 'cloud-llm' ? [LLM_MODEL] : models,
      },
      cloudLlm: { configured: cloudConfigured, model: cloudConfigured ? LLM_MODEL : null },
      video: {
        mp4Ready: caps.mp4Ready,
        ffmpeg: Boolean(caps.ffmpegBin),
        pillow: caps.hasPillow,
        edgeTts: caps.hasEdgeTts,
        macSay: caps.hasMacSay,
        installHint: caps.mp4Ready ? null : INSTALL_HINT,
      },
    },
  });
}

async function handleChat(req, res) {
  const body = await readJsonBody(req);
  const webhookUrl = body.n8nChatUrl || DEFAULT_N8N_CHAT_URL;
  const sessionId = body.sessionId || 'trainer-default';
  const chatInput = body.chatInput || '';
  const assignmentId = body.assignmentId || null;
  const learnerId = body.learnerId || null;
  const assignedContext =
    assignmentId && learnerId ? store.getLearnerContext(assignmentId, learnerId) : null;

  function finalize(result) {
    if (assignmentId && learnerId) {
      const updated = store.syncProgressFromChat(assignmentId, learnerId, result);
      if (updated) {
        result.dailyTargets = updated.dailyTargets;
        result.tests = updated.tests;
        result.streakDays = updated.streakDays;
      }
    }
    return sendJson(res, 200, result);
  }

  // Forced cloud mode
  if (LLM_MODE === 'cloud' && LLM_API_KEY) {
    try {
      const result = await handleCloudChat(
        sessionId,
        chatInput,
        body.config || {},
        body.stateSnapshot || null,
        body.history || null,
        assignedContext
      );
      return finalize(result);
    } catch (err) {
      return sendJson(res, 502, { error: err.message });
    }
  }

  // Try n8n webhook first
  try {
    const upstream = await fetchWithTimeout(
      webhookUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          chatInput,
          config: body.config || {},
          assignedSyllabus: assignedContext?.syllabus || null,
        }),
      },
      180000
    );
    const text = await upstream.text();
    if (!upstream.ok) {
      if (LLM_MODE === 'auto' && LLM_API_KEY) {
        const result = await handleCloudChat(
          sessionId,
          chatInput,
          body.config || {},
          body.stateSnapshot || null,
          body.history || null,
          assignedContext
        );
        return finalize(result);
      }
      return sendJson(res, upstream.status === 404 ? 503 : 502, {
        error:
          upstream.status === 404
            ? 'n8n webhook "/webhook/trainer-chat" not found. Import n8n-trainer-app-agent.json into n8n and toggle it Active.'
            : `n8n webhook returned HTTP ${upstream.status}`,
        details: text.slice(0, 400),
      });
    }
    let data = JSON.parse(text);
    if (Array.isArray(data)) data = data[0] || {};
    return finalize(data);
  } catch (err) {
    if (LLM_MODE === 'auto' && LLM_API_KEY) {
      try {
        const result = await handleCloudChat(
          sessionId,
          chatInput,
          body.config || {},
          body.stateSnapshot || null,
          body.history || null,
          assignedContext
        );
        return finalize(result);
      } catch (cloudErr) {
        return sendJson(res, 502, { error: cloudErr.message });
      }
    }
    return sendJson(res, 502, {
      error: `Could not reach n8n at ${webhookUrl}. Make sure n8n is running and Active — or set LLM_API_KEY for cloud mode.`,
      details: err.message,
    });
  }
}

async function handleVideoGenerate(req, res) {
  const body = await readJsonBody(req);
  const scriptWebhookUrl = body.n8nScriptUrl || DEFAULT_N8N_SCRIPT_URL;
  const ollamaUrl = body.ollamaUrl || DEFAULT_OLLAMA_URL;
  const model = body.model || DEFAULT_OLLAMA_MODEL;
  const ttsEngine = body.ttsEngine || 'auto';
  const voice = body.voice || '';

  const jobId = `vid_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const job = {
    jobId,
    stage: 'scripting',
    progress: 12,
    message: 'Generating lesson script & visual storyboard...',
    mode: null,
    scriptSource: null,
    storyboard: null,
    videoUrl: null,
    durationSec: null,
    ttsEngine: null,
    error: null,
    installHint: null,
    createdAt: new Date().toISOString(),
  };
  jobs.set(jobId, job);
  sendJson(res, 202, { jobId, stage: job.stage, progress: job.progress, message: job.message });

  (async () => {
    try {
      let storyboard = null;

      // 1. Prefer n8n webhook (when not in cloud-only mode)
      if (LLM_MODE !== 'cloud') {
        try {
          const sr = await fetchWithTimeout(
            scriptWebhookUrl,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
            120000
          );
          if (sr.ok) {
            const sdata = await sr.json();
            storyboard = normalizeStoryboard(Array.isArray(sdata) ? sdata[0] : sdata, body);
            job.scriptSource = 'n8n-webhook';
          }
        } catch {}
      }

      // 2. Cloud LLM fallback (or primary in cloud mode)
      if (!storyboard && LLM_API_KEY) {
        try {
          job.message = 'Generating lesson script via Cloud LLM...';
          const content = await callCloudLlm(
            [{ role: 'user', content: buildScriptPrompt(body) }],
            { temperature: 0.3, jsonMode: true }
          );
          storyboard = normalizeStoryboard(JSON.parse(content), body);
          job.scriptSource = 'cloud-llm';
        } catch {}
      }

      // 3. Direct Ollama fallback
      if (!storyboard && LLM_MODE !== 'cloud') {
        try {
          job.message = 'Generating lesson script directly with Ollama...';
          const direct = await generateScriptViaOllamaDirect(ollamaUrl, model, body);
          storyboard = normalizeStoryboard(direct, body);
          job.scriptSource = 'ollama-direct';
        } catch {}
      }

      // 4. Clean template fallback so learners are never blocked
      if (!storyboard) {
        storyboard = buildFallbackStoryboard(body);
        job.scriptSource = 'template-fallback';
      }

      job.storyboard = storyboard;
      const storyboardPath = path.join(VIDEOS_DIR, `${jobId}.storyboard.json`);
      fs.writeFileSync(storyboardPath, JSON.stringify(storyboard, null, 2), 'utf8');

      const caps = detectCapabilities();
      if (!caps.mp4Ready) {
        job.stage = 'ready';
        job.progress = 100;
        job.mode = 'interactive';
        job.message = 'Interactive narrated lesson ready! Install ffmpeg + Pillow to export HD MP4 files.';
        job.installHint = INSTALL_HINT;
        return;
      }

      const mp4Path = path.join(VIDEOS_DIR, `${jobId}.mp4`);
      job.stage = 'voicing';
      job.progress = 25;
      job.message = 'Synthesizing voiceover & rendering HD slides...';

      const args = [VIDEO_SCRIPT, '--storyboard', storyboardPath, '--output', mp4Path, '--tts-engine', ttsEngine];
      if (voice) args.push('--voice', voice);

      await new Promise((resolve, reject) => {
        const child = spawn(caps.pythonBin, args, { env: CHILD_ENV });
        let buf = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const ev = JSON.parse(line);
              if (ev.stage) job.stage = ev.stage;
              if (typeof ev.progress === 'number') job.progress = ev.progress;
              if (ev.message) job.message = ev.message;
              if (ev.durationSec) job.durationSec = ev.durationSec;
              if (ev.ttsEngine) job.ttsEngine = ev.ttsEngine;
              if (ev.error) job.error = ev.error;
            } catch {}
          }
        });
        child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
        child.on('close', (code) => {
          if (code === 0 && fs.existsSync(mp4Path)) {
            job.stage = 'ready';
            job.progress = 100;
            job.mode = 'mp4';
            job.videoUrl = `/videos/${jobId}.mp4`;
            job.message = 'HD explainer video ready!';
          } else {
            job.stage = 'ready';
            job.progress = 100;
            job.mode = 'interactive';
            job.error = job.error || stderr.slice(-300) || `Video renderer exited with code ${code}`;
            job.message = 'Playing in Interactive Studio mode (MP4 encode failed).';
          }
          resolve();
        });
        child.on('error', reject);
      });
    } catch (err) {
      job.stage = 'error';
      job.progress = 0;
      job.error = err.message;
      job.message = `Generation failed: ${err.message}`;
    }
  })();
}

function handleListVideos(res) {
  const files = fs
    .readdirSync(VIDEOS_DIR)
    .filter((f) => f.endsWith('.storyboard.json'))
    .sort()
    .reverse()
    .slice(0, 20);
  const items = files.map((f) => {
    const id = f.replace('.storyboard.json', '');
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(VIDEOS_DIR, f), 'utf8')); } catch {}
    const hasMp4 = fs.existsSync(path.join(VIDEOS_DIR, `${id}.mp4`));
    return {
      jobId: id,
      title: meta.title || id,
      topic: meta.topic || '',
      level: meta.level || '',
      moduleNumber: meta.moduleNumber || 1,
      durationEstimate: meta.durationEstimate || '2 min',
      mode: hasMp4 ? 'mp4' : 'interactive',
      videoUrl: hasMp4 ? `/videos/${id}.mp4` : null,
      storyboard: meta,
    };
  });
  sendJson(res, 200, { videos: items });
}

function serveVideoWithRange(req, res, filePath) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    return res.end('Video not found');
  }
  const fileSize = fs.statSync(filePath).size;
  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    const start = match ? Number(match[1]) : 0;
    const end = match && match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': 'video/mp4',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Length': fileSize, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' });
    fs.createReadStream(filePath).pipe(res);
  }
}

function serveStatic(res, reqPath) {
  const safePath = path.normalize(reqPath === '/' ? '/index.html' : reqPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fullPath)] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

/* ---------------- Admin & Cohort Helpers ---------------- */
function checkAdminAuth(req, res) {
  if (!ADMIN_PASSCODE) return true;
  const provided = req.headers['x-admin-passcode'] || '';
  if (provided === ADMIN_PASSCODE) return true;
  sendJson(res, 401, { error: 'Admin passcode required', authRequired: true });
  return false;
}

function buildFallbackSyllabusDraft({ topic, totalDays, targetLevel, goal }) {
  const days = Math.max(1, Math.min(30, Number(totalDays) || 4));
  const cleanTopic = String(topic || 'Engineering Fundamentals').trim();
  const modules = [];
  for (let d = 1; d <= days; d++) {
    const label =
      d === 1
        ? `Core Foundations & Architecture`
        : d === days
        ? `Production Troubleshooting & Mastery`
        : `Hands-On Workflow Part ${d - 1}`;
    modules.push({
      number: d,
      title: `Module ${d}: ${cleanTopic} — ${label}`,
      objective:
        d === days
          ? `Debug real-world failures in ${cleanTopic} and pass the final assessment.`
          : `Understand key mechanisms and practical commands for ${label.toLowerCase()}.`,
      dayTarget: d,
      dailyGoal:
        d === days
          ? `Review weak areas, watch Module ${d} video, and pass the final post-assessment.`
          : `Watch Module ${d} video, practice the lab, and complete the Day ${d} mini-test.`,
      quizQuestionsCount: 3,
    });
  }
  return {
    title: cleanTopic,
    topic: cleanTopic,
    description: goal || `Structured ${days}-day adaptive training plan covering ${cleanTopic}.`,
    targetLevel: targetLevel || 'Intermediate',
    totalDays: days,
    passingScore: 80,
    testFrequency: 'daily',
    modules,
  };
}

async function handleSyllabusDraft(req, res) {
  const body = await readJsonBody(req);
  const topic = String(body.topic || '').trim();
  if (!topic) return sendJson(res, 400, { error: 'Topic is required' });
  const totalDays = Math.max(1, Math.min(30, Number(body.totalDays) || 4));
  const targetLevel = String(body.targetLevel || 'Intermediate').trim();
  const goal = String(body.goal || '').trim();

  const prompt = `You are a Principal Engineering Curriculum Designer.
Draft a structured ${totalDays}-day engineering training syllabus.
- Topic: ${topic}
- Audience / Level: ${targetLevel}
- Training Goal: ${goal || 'Practical hands-on production readiness'}

Return ONLY valid JSON matching:
{
  "title": "${topic}",
  "topic": "${topic}",
  "description": "1-2 sentence overview",
  "targetLevel": "${targetLevel}",
  "totalDays": ${totalDays},
  "passingScore": 80,
  "testFrequency": "daily",
  "modules": [
    {
      "number": 1,
      "title": "Module 1: Short Title",
      "objective": "Clear measurable learning objective",
      "dayTarget": 1,
      "dailyGoal": "Actionable daily target including video/lab + frequent mini-test",
      "quizQuestionsCount": 3
    }
  ]
}
Include ${totalDays} modules (1 per day).`;

  try {
    let raw = null;
    if (LLM_API_KEY) {
      const content = await callCloudLlm([{ role: 'user', content: prompt }], {
        temperature: 0.3,
        jsonMode: true,
      });
      raw = JSON.parse(content);
    } else if (LLM_MODE !== 'cloud') {
      const r = await fetchWithTimeout(`${DEFAULT_OLLAMA_URL.replace(/\/$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: body.model || DEFAULT_OLLAMA_MODEL,
          stream: false,
          format: 'json',
          options: { temperature: 0.3 },
          messages: [{ role: 'user', content: prompt }],
        }),
      }, 90000);
      if (r.ok) {
        const d = await r.json();
        raw = JSON.parse(d?.message?.content || '{}');
      }
    }
    if (raw && Array.isArray(raw.modules) && raw.modules.length) {
      return sendJson(res, 200, { draft: raw, source: LLM_API_KEY ? 'cloud-llm' : 'ollama' });
    }
  } catch {}

  return sendJson(res, 200, {
    draft: buildFallbackSyllabusDraft({ topic, totalDays, targetLevel, goal }),
    source: 'template-fallback',
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname, searchParams } = urlObj;
  try {
    // Health & core chat/video
    if (pathname === '/api/health' && req.method === 'GET') return await handleHealth(res);
    if (pathname === '/api/chat' && req.method === 'POST') return await handleChat(req, res);
    if (pathname === '/api/video/generate' && req.method === 'POST') return await handleVideoGenerate(req, res);
    if (pathname.startsWith('/api/video/status/') && req.method === 'GET') {
      const job = jobs.get(pathname.split('/').pop());
      return job ? sendJson(res, 200, job) : sendJson(res, 404, { error: 'Job not found' });
    }
    if (pathname === '/api/videos' && req.method === 'GET') return handleListVideos(res);
    if (pathname.startsWith('/videos/') && req.method === 'GET') {
      return serveVideoWithRange(req, res, path.join(VIDEOS_DIR, path.basename(pathname)));
    }

    // Learner assignment, daily targets & frequent tests
    if (pathname === '/api/learner/context' && req.method === 'GET') {
      const assign = searchParams.get('assign') || '';
      const learner = searchParams.get('learner') || '';
      const ctx = store.getLearnerContext(assign, learner);
      return ctx ? sendJson(res, 200, ctx) : sendJson(res, 404, { error: 'Assignment not found' });
    }
    if (pathname === '/api/learner/assignments' && req.method === 'GET') {
      const learner = searchParams.get('learner') || searchParams.get('email') || '';
      return sendJson(res, 200, store.getAssignmentsForLearner(learner));
    }
    if (pathname === '/api/learner/daily-target/toggle' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const updated = store.toggleDailyTarget(b.assignmentId, b.learnerId, b.day, b.completed);
      return sendJson(res, 200, { progress: updated });
    }
    if (pathname === '/api/learner/test/record' && req.method === 'POST') {
      const b = await readJsonBody(req);
      const updated = store.recordTestResult(b.assignmentId, b.learnerId, b);
      return sendJson(res, 200, { progress: updated });
    }

    // Admin auth status (public)
    if (pathname === '/api/admin/auth-status' && req.method === 'GET') {
      return sendJson(res, 200, { required: Boolean(ADMIN_PASSCODE) });
    }

    // Protected Admin APIs
    if (pathname.startsWith('/api/admin/')) {
      if (!checkAdminAuth(req, res)) return;

      if (pathname === '/api/admin/overview' && req.method === 'GET') {
        return sendJson(res, 200, store.getAdminOverview());
      }
      if (pathname === '/api/admin/syllabus/draft' && req.method === 'POST') {
        return await handleSyllabusDraft(req, res);
      }
      if (pathname === '/api/admin/syllabi' && req.method === 'POST') {
        const b = await readJsonBody(req);
        return sendJson(res, 201, store.createSyllabus(b));
      }
      if (pathname.startsWith('/api/admin/syllabi/') && req.method === 'DELETE') {
        store.deleteSyllabus(pathname.split('/').pop());
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === '/api/admin/groups' && req.method === 'POST') {
        const b = await readJsonBody(req);
        return sendJson(res, 201, store.createGroup(b));
      }
      if (pathname.match(/^\/api\/admin\/groups\/[^/]+\/members$/) && req.method === 'POST') {
        const groupId = pathname.split('/')[4];
        const b = await readJsonBody(req);
        return sendJson(res, 200, store.addMembersToGroup(groupId, b.members || b.emails || []));
      }
      if (pathname.startsWith('/api/admin/groups/') && req.method === 'DELETE') {
        store.deleteGroup(pathname.split('/').pop());
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === '/api/admin/learners' && req.method === 'POST') {
        const b = await readJsonBody(req);
        return sendJson(res, 201, store.upsertLearner(b));
      }
      if (pathname.startsWith('/api/admin/learners/') && req.method === 'DELETE') {
        store.deleteLearner(pathname.split('/').pop());
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === '/api/admin/assignments' && req.method === 'POST') {
        const b = await readJsonBody(req);
        return sendJson(res, 201, store.createAssignment(b));
      }
      if (pathname.startsWith('/api/admin/assignments/') && req.method === 'DELETE') {
        store.deleteAssignment(pathname.split('/').pop());
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 404, { error: 'Admin endpoint not found' });
    }

    // Friendly /admin route
    if (pathname === '/admin' || pathname === '/admin/') {
      return serveStatic(res, '/admin.html');
    }

    return serveStatic(res, pathname);
  } catch (err) {
    return sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => {
  const caps = detectCapabilities();
  console.log(`\n🚀 AI Engineering Trainer Studio listening at http://${HOST}:${PORT}`);
  console.log(`   LLM Mode:           ${LLM_MODE}${LLM_API_KEY ? ` (cloud LLM configured: ${LLM_MODEL})` : ''}`);
  console.log(`   n8n Chat Webhook:   ${DEFAULT_N8N_CHAT_URL}`);
  console.log(`   Ollama API:         ${DEFAULT_OLLAMA_URL}`);
  console.log(`   Video Engine MP4:   ${caps.mp4Ready ? 'READY' : 'Interactive mode'}\n`);
});
