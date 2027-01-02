(() => {
  const PASS_KEY = 'trainer_admin_passcode';
  let passcode = sessionStorage.getItem(PASS_KEY) || '';
  let data = { syllabi: [], groups: [], learners: [], assignments: [], progress: [], stats: {} };
  let draftModules = [
    { title: 'Module 1: Core Foundations', objective: 'Build core mental model', dayTarget: 1, dailyGoal: 'Complete diagnostic & watch Module 1 video' },
    { title: 'Module 2: Hands-On Practice', objective: 'Apply key commands & workflows', dayTarget: 2, dailyGoal: 'Finish Module 2 lab & daily mini-test' },
    { title: 'Module 3: Production Mastery', objective: 'Debug edge cases & pass assessment', dayTarget: 3, dailyGoal: 'Complete Module 3 & pass post-assessment (80%+)' },
  ];

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function toast(msg) {
    const el = $('admin-toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function showErr(msg) {
    const el = $('admin-error');
    if (!msg) return el.classList.add('hidden');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  async function api(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (passcode) headers['x-admin-passcode'] = passcode;
    const res = await fetch(url, { ...opts, headers });
    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { throw new Error(`HTTP ${res.status}: unexpected response`); }
    if (res.status === 401 && json.authRequired) {
      $('auth-modal').classList.remove('hidden');
      throw new Error('Admin passcode required');
    }
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }

  function byId(list, id) { return (list || []).find((x) => x.id === id); }

  function renderModuleEditor() {
    const wrap = $('module-editor');
    wrap.innerHTML = '';
    draftModules.forEach((m, idx) => {
      const row = document.createElement('div');
      row.className = 'mod-row';
      row.innerHTML = `
        <div class="mod-row-top">
          <input class="mod-day" type="number" min="1" value="${esc(m.dayTarget || idx + 1)}" title="Day target" />
          <input class="mod-title" placeholder="Module title" value="${esc(m.title)}" />
          <button type="button" class="btn-mini danger">✕</button>
        </div>
        <input class="mod-obj" placeholder="Learning objective" value="${esc(m.objective || '')}" />
        <input class="mod-goal" placeholder="Daily target goal (e.g., watch video + take daily test)" value="${esc(m.dailyGoal || '')}" />
      `;
      row.querySelector('.mod-day').oninput = (e) => { draftModules[idx].dayTarget = Number(e.target.value) || 1; };
      row.querySelector('.mod-title').oninput = (e) => { draftModules[idx].title = e.target.value; };
      row.querySelector('.mod-obj').oninput = (e) => { draftModules[idx].objective = e.target.value; };
      row.querySelector('.mod-goal').oninput = (e) => { draftModules[idx].dailyGoal = e.target.value; };
      row.querySelector('.danger').onclick = () => {
        draftModules.splice(idx, 1);
        renderModuleEditor();
      };
      wrap.appendChild(row);
    });
  }

  function renderKPIs() {
    const s = data.stats || {};
    const kpis = [
      ['Active Assignments', s.assignmentsCount ?? 0, `${s.syllabiCount ?? 0} syllabi`],
      ['Learners', s.learnersCount ?? 0, `${s.groupsCount ?? 0} cohorts`],
      ['Avg Diagnostic', s.avgDiagnosticScore != null ? `${s.avgDiagnosticScore}%` : '—', 'Baseline'],
      ['Avg Post-Score', s.avgPostScore != null ? `${s.avgPostScore}%` : '—', s.passRate != null ? `${s.passRate}% pass rate` : 'Pending'],
      ['Tests Taken', s.totalTests ?? 0, 'Diagnostic + frequent + final'],
      ['Daily Targets Done', `${s.targetsCompleted ?? 0}/${s.targetsTotal ?? 0}`, s.targetsTotal ? `${Math.round(((s.targetsCompleted || 0) / s.targetsTotal) * 100)}% complete` : 'Assign to start'],
    ];
    $('kpi-grid').innerHTML = kpis
      .map(([l, v, sub]) => `<div class="kpi-card"><div class="kpi-label">${esc(l)}</div><div class="kpi-val">${esc(v)}</div><div class="kpi-sub">${esc(sub)}</div></div>`)
      .join('');
  }

  function inviteUrl(assignmentId, learnerId) {
    return `${window.location.origin}/?assign=${encodeURIComponent(assignmentId)}&learner=${encodeURIComponent(learnerId)}`;
  }

  function renderProgressTable() {
    const tb = $('progress-tbody');
    if (!data.progress.length) {
      tb.innerHTML = `<tr><td colspan="10" class="muted">No learners assigned yet. Go to <strong>Assign Training</strong> to create your first assignment.</td></tr>`;
      return;
    }
    tb.innerHTML = data.progress
      .map((p) => {
        const lrn = byId(data.learners, p.learnerId);
        const syl = byId(data.syllabi, p.syllabusId);
        const done = (p.dailyTargets || []).filter((t) => t.completed).length;
        const tot = (p.dailyTargets || []).length;
        const url = inviteUrl(p.assignmentId, p.learnerId);
        return `<tr>
          <td><strong>${esc(lrn?.name || p.learnerId)}</strong><br><span class="muted">${esc(lrn?.email || '')}</span></td>
          <td>${esc(syl?.title || p.topic)}</td>
          <td><span class="pill">${esc(p.phase)}</span></td>
          <td>${esc(p.level || '—')}</td>
          <td>${p.diagnosticScore != null ? `${p.diagnosticScore}%` : '—'}</td>
          <td>${p.currentModule || 0}/${p.totalModules || 0}</td>
          <td>${p.postScore != null ? `<span class="pill ${p.passed ? 'pass' : 'fail'}">${p.postScore}%</span>` : '—'}</td>
          <td>${done}/${tot}</td>
          <td>${(p.tests || []).length}</td>
          <td><button class="btn-mini copy-link" data-url="${esc(url)}">Copy Link</button></td>
        </tr>`;
      })
      .join('');
    tb.querySelectorAll('.copy-link').forEach((btn) => {
      btn.onclick = () => {
        navigator.clipboard.writeText(btn.dataset.url);
        toast('Learner invite link copied!');
      };
    });
  }

  function renderSyllabi() {
    const wrap = $('syllabi-list');
    if (!data.syllabi.length) {
      wrap.innerHTML = `<div class="muted">No syllabi yet.</div>`;
      return;
    }
    wrap.innerHTML = '';
    data.syllabi.forEach((s) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      card.innerHTML = `
        <div class="item-top">
          <div class="item-title">${esc(s.title)}</div>
          <button class="btn-mini danger">Delete</button>
        </div>
        <div class="item-meta">${esc(s.targetLevel)} • ${s.totalDays} day(s) • Pass ${s.passingScore}% • Tests: ${esc(s.testFrequency)}</div>
        <div class="muted">${esc(s.description || '')}</div>
        <ul style="padding-left:18px;font-size:12px;color:#d1d5db">
          ${(s.modules || []).map((m) => `<li><strong>Day ${m.dayTarget}:</strong> ${esc(m.title)}</li>`).join('')}
        </ul>
      `;
      card.querySelector('.danger').onclick = async () => {
        await api(`/api/admin/syllabi/${s.id}`, { method: 'DELETE' });
        toast('Syllabus deleted');
        await refresh();
      };
      wrap.appendChild(card);
    });
  }

  function renderGroupsAndLearners() {
    const gl = $('groups-list');
    gl.innerHTML = '';
    if (!data.groups.length) gl.innerHTML = `<div class="muted">No groups yet.</div>`;
    data.groups.forEach((g) => {
      const memberNames = (g.memberIds || [])
        .map((id) => byId(data.learners, id)?.email || id)
        .join(', ');
      const card = document.createElement('div');
      card.className = 'item-card';
      card.innerHTML = `
        <div class="item-top">
          <div class="item-title">${esc(g.name)} <span class="pill">${(g.memberIds || []).length} members</span></div>
          <button class="btn-mini danger">Delete</button>
        </div>
        <div class="item-meta">${esc(g.description || '')}</div>
        <div class="muted" style="font-size:11.5px">${esc(memberNames || 'No members added yet')}</div>
        <div class="inline-add">
          <input placeholder="Add emails (comma separated)..." />
          <button class="btn-mini accent">Add</button>
        </div>
      `;
      card.querySelector('.danger').onclick = async () => {
        await api(`/api/admin/groups/${g.id}`, { method: 'DELETE' });
        toast('Group deleted');
        await refresh();
      };
      card.querySelector('.accent').onclick = async () => {
        const raw = card.querySelector('.inline-add input').value;
        const emails = raw.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
        if (!emails.length) return;
        await api(`/api/admin/groups/${g.id}/members`, {
          method: 'POST',
          body: JSON.stringify({ emails }),
        });
        toast('Members added to group!');
        await refresh();
      };
      gl.appendChild(card);
    });

    const ll = $('learners-list');
    ll.innerHTML = '';
    if (!data.learners.length) ll.innerHTML = `<div class="muted">No learners registered yet.</div>`;
    data.learners.forEach((l) => {
      const card = document.createElement('div');
      card.className = 'item-card';
      card.innerHTML = `
        <div class="item-top">
          <div><strong>${esc(l.name)}</strong> <span class="muted">(${esc(l.role)})</span><br><span class="item-meta">${esc(l.email)}</span></div>
          <button class="btn-mini danger">Remove</button>
        </div>
      `;
      card.querySelector('.danger').onclick = async () => {
        await api(`/api/admin/learners/${l.id}`, { method: 'DELETE' });
        toast('Learner removed');
        await refresh();
      };
      ll.appendChild(card);
    });
  }

  function renderAssignTab() {
    $('asg-syllabus').innerHTML = data.syllabi.map((s) => `<option value="${esc(s.id)}">${esc(s.title)} (${s.totalDays}d)</option>`).join('');
    $('asg-group').innerHTML = data.groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)} (${(g.memberIds || []).length})</option>`).join('');
    $('asg-learner').innerHTML = data.learners.map((l) => `<option value="${esc(l.id)}">${esc(l.name)} — ${esc(l.email)}</option>`).join('');

    const al = $('assignments-list');
    al.innerHTML = '';
    if (!data.assignments.length) {
      al.innerHTML = `<div class="muted">No active assignments yet.</div>`;
      return;
    }
    data.assignments.forEach((a) => {
      const syl = byId(data.syllabi, a.syllabusId);
      const target =
        a.assigneeType === 'group'
          ? `Group: ${byId(data.groups, a.groupId)?.name || a.groupId}`
          : `Individual: ${byId(data.learners, a.learnerId)?.email || a.learnerId}`;
      const card = document.createElement('div');
      card.className = 'item-card';
      card.innerHTML = `
        <div class="item-top">
          <div class="item-title">${esc(syl?.title || a.syllabusId)}</div>
          <button class="btn-mini danger">Delete</button>
        </div>
        <div class="item-meta">${esc(target)} • Start ${esc(a.startDate)} • Due ${esc(a.dueDate)}</div>
        <div class="item-meta">${a.dailyMinutes} min/day • Pass ${a.passingScore}% • Tests: ${esc(a.testFrequency)}</div>
      `;
      card.querySelector('.danger').onclick = async () => {
        await api(`/api/admin/assignments/${a.id}`, { method: 'DELETE' });
        toast('Assignment deleted');
        await refresh();
      };
      al.appendChild(card);
    });
  }

  function renderTestsAndTargets() {
    const rows = [];
    data.progress.forEach((p) => {
      const lrn = byId(data.learners, p.learnerId);
      const syl = byId(data.syllabi, p.syllabusId);
      (p.tests || []).forEach((t) => {
        rows.push({
          date: t.date,
          learner: lrn?.name || p.learnerId,
          syllabus: syl?.title || p.topic,
          type: t.type,
          score: t.score,
          passed: t.passed,
          notes: t.notes || '',
        });
      });
    });
    rows.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    $('tests-tbody').innerHTML = rows.length
      ? rows
          .map((r) => `<tr>
            <td>${esc((r.date || '').slice(0, 16).replace('T', ' '))}</td>
            <td>${esc(r.learner)}</td>
            <td>${esc(r.syllabus)}</td>
            <td><span class="pill">${esc(r.type.replace(/_/g, ' '))}</span></td>
            <td><strong>${r.score}%</strong></td>
            <td><span class="pill ${r.passed ? 'pass' : 'fail'}">${r.passed ? 'PASS' : 'REVIEW'}</span></td>
            <td class="muted">${esc(r.notes)}</td>
          </tr>`)
          .join('')
      : `<tr><td colspan="7" class="muted">No test results recorded yet.</td></tr>`;

    const tm = $('targets-matrix');
    tm.innerHTML = data.progress.length
      ? data.progress
          .map((p) => {
            const lrn = byId(data.learners, p.learnerId);
            const syl = byId(data.syllabi, p.syllabusId);
            return `<div class="item-card">
              <div class="item-top">
                <div class="item-title">${esc(lrn?.name || p.learnerId)} — <span class="muted">${esc(syl?.title || '')}</span></div>
                <span class="pill">${(p.dailyTargets || []).filter((t) => t.completed).length}/${(p.dailyTargets || []).length} done</span>
              </div>
              <div class="target-pills">
                ${(p.dailyTargets || [])
                  .map((t) => `<span class="tpill ${t.completed ? 'done' : ''}" title="${esc(t.goal)}">${t.completed ? '✓' : '○'} Day ${t.day} (${esc(t.date)})</span>`)
                  .join('')}
              </div>
            </div>`;
          })
          .join('')
      : `<div class="muted">No daily targets yet.</div>`;
  }

  async function refresh() {
    showErr('');
    try {
      data = await api('/api/admin/overview');
      renderKPIs();
      renderProgressTable();
      renderSyllabi();
      renderGroupsAndLearners();
      renderAssignTab();
      renderTestsAndTargets();
    } catch (err) {
      if (err.message !== 'Admin passcode required') showErr(err.message);
    }
  }

  // Events
  document.querySelectorAll('.atab').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.atab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.apane').forEach((p) => p.classList.toggle('active', p.id === `pane-${btn.dataset.tab}`));
    };
  });

  $('btn-refresh').onclick = refresh;
  $('btn-add-module').onclick = () => {
    const nextDay = draftModules.length + 1;
    draftModules.push({ title: `Module ${nextDay}: `, objective: '', dayTarget: nextDay, dailyGoal: '' });
    renderModuleEditor();
  };

  $('btn-ai-draft').onclick = async () => {
    const topic = $('syl-topic').value.trim();
    if (!topic) return showErr('Enter a Topic / Title first before drafting with AI.');
    $('btn-ai-draft').disabled = true;
    $('btn-ai-draft').textContent = 'Drafting...';
    showErr('');
    try {
      const res = await api('/api/admin/syllabus/draft', {
        method: 'POST',
        body: JSON.stringify({
          topic,
          totalDays: Number($('syl-days').value) || 3,
          targetLevel: $('syl-level').value,
          goal: $('syl-desc').value.trim(),
        }),
      });
      const d = res.draft;
      $('syl-desc').value = d.description || '';
      if (Array.isArray(d.modules)) draftModules = d.modules;
      renderModuleEditor();
      toast(`Drafted ${draftModules.length} modules (${res.source})!`);
    } catch (err) {
      showErr(err.message);
    } finally {
      $('btn-ai-draft').disabled = false;
      $('btn-ai-draft').textContent = '✨ Draft with AI';
    }
  };

  $('btn-save-syllabus').onclick = async () => {
    const topic = $('syl-topic').value.trim();
    if (!topic) return showErr('Topic / Title is required.');
    try {
      await api('/api/admin/syllabi', {
        method: 'POST',
        body: JSON.stringify({
          title: topic,
          topic,
          description: $('syl-desc').value.trim(),
          targetLevel: $('syl-level').value,
          totalDays: Number($('syl-days').value) || draftModules.length || 3,
          passingScore: Number($('syl-pass').value) || 80,
          testFrequency: $('syl-freq').value,
          modules: draftModules,
        }),
      });
      $('syl-topic').value = '';
      $('syl-desc').value = '';
      toast('Syllabus saved!');
      await refresh();
    } catch (err) { showErr(err.message); }
  };

  $('btn-create-group').onclick = async () => {
    try {
      const emails = $('grp-emails').value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
      await api('/api/admin/groups', {
        method: 'POST',
        body: JSON.stringify({ name: $('grp-name').value.trim(), description: $('grp-desc').value.trim(), memberEmails: emails }),
      });
      $('grp-name').value = '';
      $('grp-desc').value = '';
      $('grp-emails').value = '';
      toast('Group created!');
      await refresh();
    } catch (err) { showErr(err.message); }
  };

  $('btn-add-learner').onclick = async () => {
    try {
      await api('/api/admin/learners', {
        method: 'POST',
        body: JSON.stringify({ name: $('lrn-name').value.trim(), role: $('lrn-role').value.trim(), email: $('lrn-email').value.trim() }),
      });
      $('lrn-name').value = '';
      $('lrn-role').value = '';
      $('lrn-email').value = '';
      toast('Learner saved!');
      await refresh();
    } catch (err) { showErr(err.message); }
  };

  $('asg-type').onchange = () => {
    const isGrp = $('asg-type').value === 'group';
    $('wrap-asg-group').classList.toggle('hidden', !isGrp);
    $('wrap-asg-learner').classList.toggle('hidden', isGrp);
  };

  $('btn-create-assignment').onclick = async () => {
    try {
      const isGrp = $('asg-type').value === 'group';
      const res = await api('/api/admin/assignments', {
        method: 'POST',
        body: JSON.stringify({
          syllabusId: $('asg-syllabus').value,
          assigneeType: $('asg-type').value,
          groupId: isGrp ? $('asg-group').value : null,
          learnerId: !isGrp ? $('asg-learner').value : null,
          startDate: $('asg-start').value,
          dailyMinutes: Number($('asg-minutes').value) || 30,
          passingScore: Number($('asg-pass').value) || 80,
          testFrequency: $('asg-freq').value,
        }),
      });
      toast(`Assigned! Initialized ${res.initializedCount} learner plan(s) with daily targets.`);
      await refresh();
    } catch (err) { showErr(err.message); }
  };

  $('btn-export-csv').onclick = () => {
    const header = ['Learner', 'Email', 'Syllabus', 'Phase', 'Level', 'Diagnostic%', 'Modules', 'PostScore%', 'Passed', 'TargetsDone', 'TargetsTotal', 'Tests'];
    const lines = [header.join(',')];
    data.progress.forEach((p) => {
      const lrn = byId(data.learners, p.learnerId);
      const syl = byId(data.syllabi, p.syllabusId);
      const done = (p.dailyTargets || []).filter((t) => t.completed).length;
      const tot = (p.dailyTargets || []).length;
      lines.push([
        `"${(lrn?.name || '').replace(/"/g, '""')}"`,
        lrn?.email || '',
        `"${(syl?.title || p.topic || '').replace(/"/g, '""')}"`,
        p.phase,
        p.level || '',
        p.diagnosticScore ?? '',
        `${p.currentModule || 0}/${p.totalModules || 0}`,
        p.postScore ?? '',
        p.passed ? 'Yes' : 'No',
        done,
        tot,
        (p.tests || []).length,
      ].join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `trainer-progress-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  $('btn-auth-submit').onclick = async () => {
    passcode = $('auth-passcode-input').value;
    sessionStorage.setItem(PASS_KEY, passcode);
    $('auth-modal').classList.add('hidden');
    await refresh();
  };

  // Init
  $('asg-start').value = new Date().toISOString().slice(0, 10);
  renderModuleEditor();
  fetch('/api/admin/auth-status')
    .then((r) => r.json())
    .then((s) => {
      if (!s.required) $('auth-tip').classList.remove('hidden');
    })
    .catch(() => {});
  refresh();
})();
