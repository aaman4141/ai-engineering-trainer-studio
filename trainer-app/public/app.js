(() => {
  const STORAGE_KEY = 'trainer_studio_state_v1';
  const DEFAULT_SETTINGS = {
    n8nChatUrl: 'http://127.0.0.1:5678/webhook/trainer-chat',
    n8nScriptUrl: 'http://127.0.0.1:5678/webhook/trainer-video-script',
    ollamaUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    ttsEngine: 'auto',
  };

  const PHASE_ORDER = ['onboarding', 'diagnostic', 'planning', 'training', 'post_assessment', 'completed'];
  const PHASE_LABELS = {
    onboarding: ['Pick an Engineering Topic', 'Onboarding'],
    diagnostic: ['Adaptive Knowledge Probing', 'Diagnostic'],
    planning: ['Review Your Training Plan', 'Plan Ready'],
    training: ['Interactive Training & Video Labs', 'Training'],
    post_assessment: ['Post-Training Assessment', 'Assessment'],
    completed: ['Mastery Report', 'Completed'],
  };

  let appState = loadPersisted();
  let currentVideo = null; // { mode, videoUrl, storyboard, durationSec, ttsEngine }
  let activeModuleIdx = 0;
  let slideIdx = 0;
  let isPlayingSlides = false;
  let mp4Ready = false;
  let assignedCtx = null; // { assignmentId, learnerId, syllabus, dailyTargets, tests, streakDays }

  const $ = (id) => document.getElementById(id);

  function newSessionId() {
    return 'eng_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
  }

  function loadPersisted() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && saved.sessionId) {
        return {
          ...saved,
          settings: { ...DEFAULT_SETTINGS, ...(saved.settings || {}) },
          messages: Array.isArray(saved.messages) ? saved.messages : [],
          learner: saved.learner || freshLearner(),
        };
      }
    } catch {}
    return {
      sessionId: newSessionId(),
      settings: { ...DEFAULT_SETTINGS },
      messages: [],
      learner: freshLearner(),
    };
  }

  function freshLearner() {
    return {
      phase: 'onboarding',
      topic: '',
      level: '',
      diagnosticScore: null,
      diagnosticAsked: 0,
      diagnosticTotal: 5,
      weakAreas: [],
      modules: [],
      currentModule: 0,
      activeModule: 1,
      totalModules: 3,
      postScore: null,
      postAsked: 0,
      postTotal: 5,
      passed: false,
      scoreDelta: null,
    };
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderMarkdown(md) {
    let text = escapeHtml(md || '');
    const blocks = [];
    text = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = blocks.length;
      blocks.push(`<pre><code class="lang-${lang}">${code.replace(/\n$/, '')}</code></pre>`);
      return `@@CODEBLOCK_${idx}@@`;
    });
    text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    text = text.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>');
    text = text.replace(/^##\s+(.+)$/gm, '<h2>$1</h2>');
    text = text.replace(/^---+$/gm, '<hr>');
    text = text.replace(/^&gt;\s+(.+)$/gm, '<blockquote>$1</blockquote>');
    text = text.replace(/^-\s+(.+)$/gm, '<li>$1</li>');
    text = text.replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`);
    text = text.replace(/^\d+\.\s+(.+)$/gm, '<li>$1</li>');
    text = text
      .split(/\n{2,}/)
      .map((chunk) => {
        const trimmed = chunk.trim();
        if (!trimmed) return '';
        if (/^<(h2|h3|ul|ol|pre|hr|blockquote)/.test(trimmed) || trimmed.startsWith('@@CODEBLOCK_')) {
          return trimmed;
        }
        return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
      })
      .join('');
    text = text.replace(/@@CODEBLOCK_(\d+)@@/g, (_, idx) => blocks[Number(idx)] || '');
    return text;
  }

  function showBanner(msg) {
    const el = $('global-banner');
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function switchTab(tabName) {
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === tabName);
    });
    document.querySelectorAll('.panel').forEach((p) => {
      p.classList.toggle('active', p.id === `panel-${tabName}`);
    });
    if (tabName === 'video') {
      $('video-ready-dot').classList.add('hidden');
      renderModuleTabs();
      loadVideoLibrary();
    } else {
      stopSlidePlayback();
    }
  }

  function renderSidebar() {
    const l = appState.learner;
    const [title, pill] = PHASE_LABELS[l.phase] || ['Training Session', l.phase];
    $('stage-title').textContent = title;
    $('phase-pill').textContent = pill;

    const currentIdx = Math.max(0, PHASE_ORDER.indexOf(l.phase));
    document.querySelectorAll('#stepper li').forEach((li) => {
      const idx = PHASE_ORDER.indexOf(li.dataset.phase);
      li.classList.toggle('active', idx === currentIdx);
      li.classList.toggle('done', idx < currentIdx || (l.phase === 'completed' && idx === currentIdx));
    });

    $('diag-count').textContent =
      l.diagnosticAsked > 0 || l.phase === 'diagnostic' ? `${l.diagnosticAsked}/${l.diagnosticTotal}` : '';
    $('mod-count').textContent =
      l.modules && l.modules.length ? `${l.currentModule}/${l.totalModules}` : '';
    $('post-count').textContent =
      l.postAsked > 0 || l.phase === 'post_assessment' ? `${l.postAsked}/${l.postTotal}` : '';

    $('prof-topic').textContent = l.topic || '—';
    const lvlEl = $('prof-level');
    lvlEl.textContent = l.level || 'Unassessed';
    lvlEl.className = 'level-badge ' + (l.level || '');

    $('prof-pre').textContent = l.diagnosticScore !== null && l.diagnosticScore !== undefined ? `${l.diagnosticScore}%` : '—';
    $('prof-post').textContent = l.postScore !== null && l.postScore !== undefined ? `${l.postScore}%` : '—';

    const deltaEl = $('prof-delta');
    if (l.scoreDelta !== null && l.scoreDelta !== undefined) {
      const sign = l.scoreDelta >= 0 ? '+' : '';
      deltaEl.textContent = `${l.passed ? 'PASSED' : 'NEEDS REVIEW'} • Delta ${sign}${l.scoreDelta}%`;
      deltaEl.className = 'delta-pill' + (l.passed ? '' : ' fail');
    } else {
      deltaEl.className = 'delta-pill hidden';
    }

    const weakWrap = $('weak-areas-wrap');
    const weakEl = $('prof-weak');
    if (l.weakAreas && l.weakAreas.length) {
      weakWrap.classList.remove('hidden');
      weakEl.innerHTML = l.weakAreas.map((w) => `<span class="tag">${escapeHtml(w)}</span>`).join('');
    } else {
      weakWrap.classList.add('hidden');
      weakEl.innerHTML = '';
    }

    renderDailyTargets();
    renderTestsList();
    renderQuickActions();
    renderModuleTabs();
  }

  function renderDailyTargets() {
    const panel = $('daily-targets-panel');
    const list = $('daily-targets-list');
    const targets = assignedCtx?.dailyTargets || [];
    if (!targets.length) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    const doneCount = targets.filter((t) => t.completed).length;
    $('streak-pill').textContent = `${doneCount}/${targets.length} done`;
    list.innerHTML = '';
    targets.forEach((t) => {
      const label = document.createElement('label');
      label.className = 'target-item' + (t.completed ? ' done' : '');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(t.completed);
      cb.onchange = () => toggleTarget(t.day, cb.checked);
      const span = document.createElement('span');
      span.innerHTML = `<strong>Day ${t.day}:</strong> ${escapeHtml(t.goal || t.title)}`;
      label.appendChild(cb);
      label.appendChild(span);
      list.appendChild(label);
    });
  }

  function renderTestsList() {
    const panel = $('tests-panel');
    const list = $('tests-list');
    const tests = assignedCtx?.tests || [];
    if (!tests.length) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    list.innerHTML = tests
      .slice(-5)
      .reverse()
      .map((t) => {
        const label = t.type.replace(/_/g, ' ');
        return `<div class="test-row"><span>${escapeHtml(label)}</span><span class="test-score ${t.passed ? 'pass' : 'fail'}">${t.score}%</span></div>`;
      })
      .join('');
  }

  async function toggleTarget(day, completed) {
    if (!assignedCtx) return;
    const res = await fetchJsonSafe('/api/learner/daily-target/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignmentId: assignedCtx.assignmentId,
        learnerId: assignedCtx.learnerId,
        day,
        completed,
      }),
    });
    if (res.ok && res.data?.progress) {
      assignedCtx.dailyTargets = res.data.progress.dailyTargets;
      assignedCtx.streakDays = res.data.progress.streakDays;
      renderDailyTargets();
    }
  }

  async function loadAssignmentContext(assignmentId, learnerId) {
    const res = await fetchJsonSafe(
      `/api/learner/context?assign=${encodeURIComponent(assignmentId)}&learner=${encodeURIComponent(learnerId)}`
    );
    if (!res.ok) {
      showBanner(res.data?.error || 'Could not load assigned syllabus.');
      return;
    }
    const { assignment, syllabus, learner, progress } = res.data;
    assignedCtx = {
      assignmentId: assignment.id,
      learnerId,
      syllabus,
      learner,
      dailyTargets: progress.dailyTargets || [],
      tests: progress.tests || [],
      streakDays: progress.streakDays || 0,
    };
    appState.sessionId = progress.sessionId || `asg_${assignment.id}_${learnerId}`;
    appState.learner = {
      ...appState.learner,
      phase: progress.phase || 'diagnostic',
      topic: syllabus.topic || syllabus.title,
      level: progress.level || '',
      diagnosticScore: progress.diagnosticScore ?? null,
      diagnosticAsked: progress.diagnosticAsked || 0,
      modules: (syllabus.modules || []).map((m) => m.title),
      currentModule: progress.currentModule || 0,
      totalModules: (syllabus.modules || []).length || 3,
      weakAreas: progress.weakAreas || [],
      postScore: progress.postScore ?? null,
      passed: Boolean(progress.passed),
      scoreDelta: progress.scoreDelta ?? null,
    };
    saveState();
    renderSidebar();
    if (appState.messages.length === 0) {
      sendMessage(`Hi! I'm assigned to the syllabus "${syllabus.title}". Please start my diagnostic assessment.`);
    }
  }

  function renderQuickActions() {
    const l = appState.learner;
    const container = $('quick-actions');
    const chips = [];

    if (l.phase === 'planning') {
      chips.push({ label: '🚀 Start Module 1', send: 'Ready! Let’s start Module 1.' });
      chips.push({ label: '🎬 Preview Video Studio', action: () => switchTab('video'), video: true });
    } else if (l.phase === 'training') {
      chips.push({
        label: '🎬 Generate Video for Active Module',
        action: () => {
          activeModuleIdx = Math.max(0, (l.activeModule || 1) - 1);
          switchTab('video');
          generateVideoForActiveModule();
        },
        video: true,
      });
      chips.push({ label: '📝 Take Quick Test', send: 'Give me a quick 3-question test on the current module and weak areas.' });
      chips.push({ label: 'Explain with a simpler analogy', send: 'Can you explain this module with a simpler real-world analogy?' });
      chips.push({ label: 'Ready for next step →', send: 'I understand this module and I am ready to continue.' });
    } else if (l.phase === 'diagnostic') {
      chips.push({ label: '📝 Take Quick Test', send: 'Give me a quick 3-question check on this topic.' });
    } else if (l.phase === 'completed') {
      chips.push({ label: 'Retake Assessment', send: 'I want to review my weak areas and retake the post-training assessment.' });
      chips.push({ label: 'Start New Topic', action: () => resetSession() });
    }

    container.innerHTML = '';
    chips.forEach((c) => {
      const btn = document.createElement('button');
      btn.className = 'action-chip' + (c.video ? ' video' : '');
      btn.textContent = c.label;
      btn.onclick = () => (c.action ? c.action() : sendMessage(c.send));
      container.appendChild(btn);
    });
  }

  function renderMessages() {
    const wrap = $('chat-messages');
    const welcome = $('welcome-card');
    if (appState.messages.length === 0) {
      wrap.innerHTML = '';
      wrap.appendChild(welcome);
      welcome.classList.remove('hidden');
      return;
    }
    wrap.innerHTML = '';
    appState.messages.forEach((m) => {
      const el = document.createElement('div');
      el.className = `msg ${m.role}`;
      el.innerHTML = `<div class="msg-bubble">${m.role === 'user' ? escapeHtml(m.content).replace(/\n/g, '<br>') : renderMarkdown(m.content)}</div>`;
      wrap.appendChild(el);
    });
    wrap.scrollTop = wrap.scrollHeight;
  }

  function appendTyping() {
    const wrap = $('chat-messages');
    const el = document.createElement('div');
    el.className = 'msg assistant';
    el.id = 'typing-indicator';
    el.innerHTML = `<div class="msg-bubble"><div class="typing"><span></span><span></span><span></span></div></div>`;
    wrap.appendChild(el);
    wrap.scrollTop = wrap.scrollHeight;
  }

  function removeTyping() {
    const el = $('typing-indicator');
    if (el) el.remove();
  }

  async function fetchJsonSafe(url, options = {}) {
    const res = await fetch(url, options);
    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      const isHtml = /^\s*<!doctype|^\s*<html/i.test(raw);
      return {
        ok: false,
        status: res.status,
        isHtmlError: isHtml,
        data: {
          error: isHtml
            ? `Server is waking up or temporarily unavailable (HTTP ${res.status}). Please retry in a few seconds.`
            : raw.slice(0, 220) || `Unexpected non-JSON response (HTTP ${res.status}).`,
        },
      };
    }
    return { ok: res.ok, status: res.status, isHtmlError: false, data };
  }

  async function sendMessage(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    showBanner('');
    $('chat-input').value = '';
    $('btn-send').disabled = true;

    const priorHistory = appState.messages.slice(-14);
    const stateSnapshot = { ...appState.learner };

    appState.messages.push({ role: 'user', content: clean });
    renderMessages();
    appendTyping();
    saveState();

    const payload = JSON.stringify({
      sessionId: appState.sessionId,
      chatInput: clean,
      n8nChatUrl: appState.settings.n8nChatUrl,
      assignmentId: assignedCtx?.assignmentId || null,
      learnerId: assignedCtx?.learnerId || null,
      stateSnapshot,
      history: priorHistory,
    });

    try {
      let result = await fetchJsonSafe('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });

      // Auto-retry once if Render Free returned a transient HTML wake-up/502 page
      if (!result.ok && result.isHtmlError) {
        showBanner('Server is waking up — retrying automatically...');
        await new Promise((r) => setTimeout(r, 2500));
        result = await fetchJsonSafe('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
      }

      removeTyping();

      if (!result.ok) {
        showBanner(result.data?.error || 'Request failed.');
        return;
      }

      showBanner('');
      const data = result.data;

      const reply = data.output || data.reply || 'No response received.';
      appState.messages.push({ role: 'assistant', content: reply });

      // Update learner profile state from structured n8n response
      const prevPhase = appState.learner.phase;
      appState.learner = {
        ...appState.learner,
        phase: data.phase || appState.learner.phase,
        topic: data.topic ?? appState.learner.topic,
        level: data.level ?? appState.learner.level,
        diagnosticScore: data.diagnosticScore ?? appState.learner.diagnosticScore,
        diagnosticAsked: data.diagnosticAsked ?? appState.learner.diagnosticAsked,
        diagnosticTotal: data.diagnosticTotal ?? appState.learner.diagnosticTotal,
        weakAreas: Array.isArray(data.weakAreas) ? data.weakAreas : appState.learner.weakAreas,
        modules: Array.isArray(data.modules) ? data.modules : appState.learner.modules,
        currentModule: data.currentModule ?? appState.learner.currentModule,
        activeModule: data.activeModule ?? appState.learner.activeModule,
        totalModules: data.totalModules ?? appState.learner.totalModules,
        postScore: data.postScore ?? appState.learner.postScore,
        postAsked: data.postAsked ?? appState.learner.postAsked,
        postTotal: data.postTotal ?? appState.learner.postTotal,
        passed: data.passed ?? appState.learner.passed,
        scoreDelta: data.scoreDelta ?? appState.learner.scoreDelta,
      };

      if (data.phase === 'training' && prevPhase !== 'training') {
        $('video-ready-dot').classList.remove('hidden');
        activeModuleIdx = Math.max(0, (appState.learner.activeModule || 1) - 1);
      }

      if (assignedCtx) {
        if (Array.isArray(data.dailyTargets)) assignedCtx.dailyTargets = data.dailyTargets;
        if (Array.isArray(data.tests)) assignedCtx.tests = data.tests;
        if (data.streakDays != null) assignedCtx.streakDays = data.streakDays;
      }

      saveState();
      renderMessages();
      renderSidebar();
    } catch (err) {
      removeTyping();
      showBanner(`Network error: ${err.message}`);
    } finally {
      $('btn-send').disabled = false;
      $('chat-input').focus();
    }
  }

  function resetSession() {
    stopSlidePlayback();
    appState.sessionId = newSessionId();
    appState.messages = [];
    appState.learner = freshLearner();
    saveState();
    renderMessages();
    renderSidebar();
    switchTab('chat');
    showBanner('');
  }

  /* ---------------- Video Studio ---------------- */
  function getModuleList() {
    const l = appState.learner;
    if (l.modules && l.modules.length) return l.modules;
    return [
      `Module 1: ${l.topic ? l.topic + ' Core Foundations' : 'Core Mental Model'}`,
      `Module 2: ${l.topic ? l.topic + ' Hands-On Workflows' : 'Practical Workflows'}`,
      `Module 3: ${l.topic ? l.topic + ' Pitfalls & Mastery' : 'Production Best Practices'}`,
    ];
  }

  function renderModuleTabs() {
    const mods = getModuleList();
    if (activeModuleIdx >= mods.length) activeModuleIdx = 0;
    const container = $('module-tabs');
    container.innerHTML = '';
    mods.forEach((m, i) => {
      const btn = document.createElement('button');
      btn.className = 'mod-tab' + (i === activeModuleIdx ? ' active' : '');
      btn.textContent = m.length > 34 ? m.slice(0, 32) + '…' : m;
      btn.title = m;
      btn.onclick = () => {
        activeModuleIdx = i;
        renderModuleTabs();
      };
      container.appendChild(btn);
    });
  }

  async function generateVideoForActiveModule() {
    const mods = getModuleList();
    const moduleTitle = mods[activeModuleIdx] || `Module ${activeModuleIdx + 1}`;
    const l = appState.learner;

    $('btn-generate-video').disabled = true;
    $('render-card').classList.remove('hidden');
    updateRenderProgress('scripting', 12, 'Generating lesson script & visual storyboard...');

    try {
      const startRes = await fetchJsonSafe('/api/video/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          topic: l.topic || 'Engineering Fundamentals',
          level: l.level || 'Intermediate',
          moduleTitle,
          moduleNumber: activeModuleIdx + 1,
          totalModules: mods.length,
          weakAreas: l.weakAreas || [],
          n8nScriptUrl: appState.settings.n8nScriptUrl,
          ollamaUrl: appState.settings.ollamaUrl,
          model: appState.settings.model,
          ttsEngine: appState.settings.ttsEngine,
        }),
      });
      const startData = startRes.data;
      if (!startRes.ok) throw new Error(startData.error || 'Could not start video job');

      const jobId = startData.jobId;
      let done = false;
      while (!done) {
        await new Promise((r) => setTimeout(r, 900));
        const stRes = await fetchJsonSafe(`/api/video/status/${jobId}`);
        if (!stRes.ok) {
          if (stRes.isHtmlError) continue;
          throw new Error(stRes.data?.error || 'Could not poll video status');
        }
        const job = stRes.data;
        updateRenderProgress(job.stage, job.progress || 0, job.message || '');

        if (job.stage === 'ready') {
          done = true;
          setTimeout(() => $('render-card').classList.add('hidden'), 800);
          displayVideoResult(job);
          loadVideoLibrary();
        } else if (job.stage === 'error') {
          done = true;
          showBanner(job.error || 'Video generation failed.');
        }
      }
    } catch (err) {
      showBanner(`Video error: ${err.message}`);
    } finally {
      $('btn-generate-video').disabled = false;
    }
  }

  function updateRenderProgress(stage, pct, msg) {
    $('render-msg').textContent = msg;
    $('render-pct').textContent = `${pct}%`;
    $('render-bar').style.width = `${pct}%`;
    const order = ['scripting', 'voicing', 'rendering', 'encoding', 'ready'];
    const idx = order.indexOf(stage);
    $('rs-scripting').classList.toggle('done', idx >= 1);
    $('rs-voicing').classList.toggle('done', idx >= 2);
    $('rs-rendering').classList.toggle('done', idx >= 3);
    $('rs-encoding').classList.toggle('done', idx >= 4);
  }

  function displayVideoResult(videoObj) {
    currentVideo = videoObj;
    slideIdx = 0;
    stopSlidePlayback();

    $('player-empty').classList.add('hidden');
    $('player-mode-bar').classList.remove('hidden');

    const hasMp4 = Boolean(videoObj.videoUrl && videoObj.mode === 'mp4');
    $('mode-mp4').disabled = !hasMp4;
    $('mode-mp4').title = hasMp4 ? '' : 'Install ffmpeg + Pillow to enable MP4 export';

    const dl = $('btn-download-mp4');
    if (hasMp4) {
      $('mp4-player').src = videoObj.videoUrl;
      dl.href = videoObj.videoUrl;
      dl.download = `${(videoObj.storyboard?.title || 'lesson').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.mp4`;
      dl.classList.remove('hidden');
      $('video-meta-badge').textContent = `${videoObj.durationSec ? videoObj.durationSec + 's • ' : ''}${videoObj.ttsEngine || 'narrated'} • ${videoObj.scriptSource || 'AI'}`;
      setPlayerMode('mp4');
    } else {
      dl.classList.add('hidden');
      $('video-meta-badge').textContent = `Interactive Mode • ${videoObj.storyboard?.scenes?.length || 0} scenes`;
      setPlayerMode('interactive');
    }
  }

  function setPlayerMode(mode) {
    stopSlidePlayback();
    $('mode-mp4').classList.toggle('active', mode === 'mp4');
    $('mode-interactive').classList.toggle('active', mode === 'interactive');
    if (mode === 'mp4' && currentVideo?.videoUrl) {
      $('mp4-player').classList.remove('hidden');
      $('interactive-player').classList.add('hidden');
    } else {
      $('mp4-player').pause();
      $('mp4-player').classList.add('hidden');
      $('interactive-player').classList.remove('hidden');
      renderSlide();
    }
  }

  function renderSlide() {
    const sb = currentVideo?.storyboard;
    if (!sb || !sb.scenes || !sb.scenes.length) return;
    const total = sb.scenes.length;
    slideIdx = Math.max(0, Math.min(slideIdx, total - 1));
    const s = sb.scenes[slideIdx];

    $('sl-meta').textContent = `${sb.topic || 'Engineering'} • ${sb.level || 'Adaptive'} • Module ${sb.moduleNumber || 1}/${sb.totalModules || 3}`;
    $('sl-counter').textContent = `Scene ${slideIdx + 1} / ${total}`;
    $('sl-badge').textContent = s.badge || 'CONCEPT';
    $('sl-title').textContent = s.title || `Scene ${slideIdx + 1}`;

    const body = $('sl-body');
    body.innerHTML = '';

    if (s.bullets && s.bullets.length) {
      const card = document.createElement('div');
      card.className = 'slide-card';
      card.innerHTML = `<ul>${s.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`;
      body.appendChild(card);
    }

    if (s.codeSnippet && s.codeSnippet.trim()) {
      const pre = document.createElement('div');
      pre.className = 'slide-code';
      pre.textContent = s.codeSnippet;
      body.appendChild(pre);
    }

    if (s.diagramSteps && s.diagramSteps.length) {
      const strip = document.createElement('div');
      strip.className = 'diagram-strip';
      strip.innerHTML = s.diagramSteps
        .map((st, idx) => `<div class="diag-box">${escapeHtml(st)}</div>${idx < s.diagramSteps.length - 1 ? '<span class="diag-arrow">→</span>' : ''}`)
        .join('');
      body.appendChild(strip);
    }

    const take = $('sl-takeaway');
    if (s.takeaway) {
      take.textContent = `KEY TAKEAWAY: ${s.takeaway}`;
      take.classList.remove('hidden');
    } else {
      take.classList.add('hidden');
    }

    $('sl-caption').textContent = s.narration || '';
  }

  function stopSlidePlayback() {
    isPlayingSlides = false;
    $('sl-play').textContent = '▶ Play with Voiceover';
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  function playSlidesFromCurrent() {
    if (isPlayingSlides) {
      stopSlidePlayback();
      return;
    }
    const sb = currentVideo?.storyboard;
    if (!sb?.scenes?.length) return;
    isPlayingSlides = true;
    $('sl-play').textContent = '⏸ Pause';

    const speakStep = () => {
      if (!isPlayingSlides) return;
      renderSlide();
      const s = sb.scenes[slideIdx];
      const text = s.narration || s.title;

      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.02;
        utter.onend = () => {
          if (!isPlayingSlides) return;
          if (slideIdx < sb.scenes.length - 1) {
            slideIdx += 1;
            setTimeout(speakStep, 450);
          } else {
            stopSlidePlayback();
          }
        };
        window.speechSynthesis.speak(utter);
      } else {
        setTimeout(() => {
          if (!isPlayingSlides) return;
          if (slideIdx < sb.scenes.length - 1) {
            slideIdx += 1;
            speakStep();
          } else {
            stopSlidePlayback();
          }
        }, 4500);
      }
    };

    speakStep();
  }

  async function loadVideoLibrary() {
    try {
      const res = await fetchJsonSafe('/api/videos');
      if (!res.ok) return;
      const data = res.data;
      const grid = $('video-library');
      if (!data.videos || !data.videos.length) {
        grid.innerHTML = `<div class="muted small">No generated videos yet.</div>`;
        return;
      }
      grid.innerHTML = '';
      data.videos.forEach((v) => {
        const card = document.createElement('div');
        card.className = 'lib-card';
        card.innerHTML = `
          <div class="lib-title">${escapeHtml(v.title)}</div>
          <div class="lib-meta">${escapeHtml(v.topic || 'General')} • ${escapeHtml(v.level || 'Adaptive')} • ${v.mode === 'mp4' ? 'HD MP4' : 'Interactive'}</div>
        `;
        card.onclick = () => displayVideoResult(v);
        grid.appendChild(card);
      });
    } catch {}
  }

  async function checkHealth() {
    try {
      const res = await fetchJsonSafe('/api/health');
      if (!res.ok) return;
      const data = res.data;
      const { n8n, ollama, video } = data.services;

      $('dot-n8n').className = 'dot ' + (n8n.up ? 'ok' : 'err');
      $('txt-n8n').textContent = n8n.up ? 'Online' : 'Offline';

      $('dot-ollama').className = 'dot ' + (ollama.up ? 'ok' : 'err');
      $('txt-ollama').textContent = ollama.up ? `${ollama.models.length} model(s)` : 'Offline';

      mp4Ready = video.mp4Ready;
      $('dot-video').className = 'dot ' + (video.mp4Ready ? 'ok' : 'warn');
      $('txt-video').textContent = video.mp4Ready ? 'MP4 Ready' : 'Interactive';
      $('mp4-install-hint').classList.toggle('hidden', video.mp4Ready);
      if (video.installHint) $('install-cmd').textContent = video.installHint;

      if (ollama.models && ollama.models.length) {
        const sel = $('set-model');
        const current = appState.settings.model;
        sel.innerHTML = ollama.models
          .map((m) => `<option value="${escapeHtml(m)}" ${m === current ? 'selected' : ''}>${escapeHtml(m)}</option>`)
          .join('');
        if (!ollama.models.includes(current)) {
          appState.settings.model = ollama.models[0];
          saveState();
        }
      }
    } catch {
      $('dot-n8n').className = 'dot err';
      $('txt-n8n').textContent = 'Error';
    }
  }

  /* ---------------- Wire Events ---------------- */
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.onclick = () => sendMessage(`I want to train on ${chip.dataset.topic}`);
  });

  $('chat-form').onsubmit = (e) => {
    e.preventDefault();
    sendMessage($('chat-input').value);
  };

  $('chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage($('chat-input').value);
    }
  });

  $('btn-reset').onclick = resetSession;
  $('btn-generate-video').onclick = generateVideoForActiveModule;
  $('mode-mp4').onclick = () => setPlayerMode('mp4');
  $('mode-interactive').onclick = () => setPlayerMode('interactive');
  $('sl-prev').onclick = () => { stopSlidePlayback(); slideIdx = Math.max(0, slideIdx - 1); renderSlide(); };
  $('sl-next').onclick = () => { stopSlidePlayback(); const t = currentVideo?.storyboard?.scenes?.length || 1; slideIdx = Math.min(t - 1, slideIdx + 1); renderSlide(); };
  $('sl-play').onclick = playSlidesFromCurrent;

  $('btn-minicheck-send').onclick = () => {
    const val = $('minicheck-input').value.trim();
    if (!val) return;
    $('minicheck-input').value = '';
    switchTab('chat');
    sendMessage(val);
  };

  $('btn-copy-install').onclick = () => {
    navigator.clipboard.writeText($('install-cmd').textContent);
    $('btn-copy-install').textContent = 'Copied!';
    setTimeout(() => ($('btn-copy-install').textContent = 'Copy'), 1500);
  };

  // Settings modal
  $('btn-settings').onclick = () => {
    $('set-chat-url').value = appState.settings.n8nChatUrl;
    $('set-script-url').value = appState.settings.n8nScriptUrl;
    $('set-ollama-url').value = appState.settings.ollamaUrl;
    $('set-model').value = appState.settings.model;
    $('set-tts').value = appState.settings.ttsEngine;
    $('settings-modal').classList.remove('hidden');
  };
  $('btn-close-settings').onclick = () => $('settings-modal').classList.add('hidden');
  $('btn-test-health').onclick = checkHealth;
  $('btn-save-settings').onclick = () => {
    appState.settings.n8nChatUrl = $('set-chat-url').value.trim();
    appState.settings.n8nScriptUrl = $('set-script-url').value.trim();
    appState.settings.ollamaUrl = $('set-ollama-url').value.trim();
    appState.settings.model = $('set-model').value;
    appState.settings.ttsEngine = $('set-tts').value;
    saveState();
    $('settings-modal').classList.add('hidden');
    checkHealth();
  };

  $('btn-lookup-email').onclick = async () => {
    const email = $('assigned-email-input').value.trim();
    if (!email) return;
    const res = await fetchJsonSafe(`/api/learner/assignments?email=${encodeURIComponent(email)}`);
    if (!res.ok || !res.data?.items?.length) {
      showBanner('No assigned syllabus found for that email. Ask your admin to assign one in /admin.');
      return;
    }
    const first = res.data.items[0];
    appState.messages = [];
    await loadAssignmentContext(first.assignment.id, res.data.learner.id);
  };

  // Initial render
  renderMessages();
  renderSidebar();
  checkHealth();

  // Auto-load assignment if opened via Admin invite link (?assign=...&learner=...)
  const params = new URLSearchParams(window.location.search);
  if (params.get('assign') && params.get('learner')) {
    loadAssignmentContext(params.get('assign'), params.get('learner'));
  }
})();
