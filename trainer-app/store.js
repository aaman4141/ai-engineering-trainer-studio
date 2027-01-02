/**
 * Lightweight persistent JSON store for Admin Console, Syllabi, Groups,
 * Assignments, Daily Targets, and Frequent Test Tracking.
 * Zero external dependencies — atomic writes to trainer-app/data/store.json.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function addDaysIso(startIso, offsetDays) {
  const d = startIso ? new Date(`${startIso}T00:00:00Z`) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function defaultSeed() {
  const now = new Date().toISOString();
  const syllabusId = 'syl_sample_linux_net';
  const groupId = 'grp_sample_eng';
  return {
    syllabi: [
      {
        id: syllabusId,
        title: 'Linux Networking & Troubleshooting',
        topic: 'Linux Networking & Troubleshooting',
        description: 'Core packet flow, DNS/routing diagnostics, firewall inspection, and live outage triage.',
        targetLevel: 'Intermediate',
        totalDays: 3,
        passingScore: 80,
        testFrequency: 'daily',
        modules: [
          {
            number: 1,
            title: 'Module 1: Interfaces, IP & OSI Packet Flow',
            objective: 'Trace packets across L2/L3/L4 using ip, arp, and ss commands.',
            dayTarget: 1,
            dailyGoal: 'Complete diagnostic, watch Module 1 video, and trace a local socket path.',
            quizQuestionsCount: 3,
          },
          {
            number: 2,
            title: 'Module 2: DNS, Routing & Path Diagnostics',
            objective: 'Isolate resolution vs. routing failures with dig, traceroute, and ip route.',
            dayTarget: 2,
            dailyGoal: 'Watch Module 2 video and pass the Day 2 routing mini-test.',
            quizQuestionsCount: 3,
          },
          {
            number: 3,
            title: 'Module 3: Firewalls, Packet Capture & Triage',
            objective: 'Use tcpdump and iptables/nftables inspection to resolve production drops.',
            dayTarget: 3,
            dailyGoal: 'Finish Module 3 lab and pass the final post-training assessment (80%+).',
            quizQuestionsCount: 3,
          },
        ],
        createdAt: now,
      },
    ],
    groups: [
      {
        id: groupId,
        name: 'Network Engineering Cohort',
        description: 'Sample group — add engineers or create your own cohorts.',
        memberIds: [],
        createdAt: now,
      },
    ],
    learners: [],
    assignments: [],
    progress: {},
  };
}

let storeCache = null;

function loadStore() {
  if (storeCache) return storeCache;
  if (fs.existsSync(STORE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
      storeCache = {
        syllabi: Array.isArray(parsed.syllabi) ? parsed.syllabi : [],
        groups: Array.isArray(parsed.groups) ? parsed.groups : [],
        learners: Array.isArray(parsed.learners) ? parsed.learners : [],
        assignments: Array.isArray(parsed.assignments) ? parsed.assignments : [],
        progress: parsed.progress && typeof parsed.progress === 'object' ? parsed.progress : {},
      };
      return storeCache;
    } catch {
      // fall through to seed if file corrupted
    }
  }
  storeCache = defaultSeed();
  saveStore();
  return storeCache;
}

function saveStore() {
  const data = storeCache || defaultSeed();
  const tmp = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, STORE_FILE);
}

function progressKey(assignmentId, learnerId) {
  return `${assignmentId}:${learnerId}`;
}

function buildDailyTargets(syllabus, startDate, dailyMinutes) {
  const totalDays = Math.max(1, Number(syllabus.totalDays) || syllabus.modules.length || 3);
  const targets = [];
  for (let day = 1; day <= totalDays; day++) {
    const mod =
      syllabus.modules.find((m) => Number(m.dayTarget) === day) ||
      syllabus.modules[Math.min(day - 1, Math.max(0, syllabus.modules.length - 1))];
    const isLast = day === totalDays;
    targets.push({
      day,
      date: addDaysIso(startDate, day - 1),
      title: isLast && !mod ? 'Final Review & Post-Assessment' : (mod?.title || `Day ${day} Practice`),
      goal:
        mod?.dailyGoal ||
        (isLast
          ? `Complete final review and pass the post-training assessment (${syllabus.passingScore || 80}%+).`
          : `Study ${mod?.title || `Module ${day}`} and complete the daily knowledge check.`),
      minutes: Number(dailyMinutes) || 30,
      completed: false,
      completedAt: null,
    });
  }
  return targets;
}

function ensureProgress(assignment, learnerId) {
  const store = loadStore();
  const key = progressKey(assignment.id, learnerId);
  if (store.progress[key]) return store.progress[key];

  const syllabus = store.syllabi.find((s) => s.id === assignment.syllabusId);
  const totalModules = syllabus?.modules?.length || 3;
  const p = {
    key,
    assignmentId: assignment.id,
    learnerId,
    syllabusId: assignment.syllabusId,
    sessionId: `asg_${assignment.id}_${learnerId}`,
    phase: 'diagnostic',
    topic: syllabus?.topic || syllabus?.title || 'Engineering',
    level: '',
    diagnosticScore: null,
    diagnosticAsked: 0,
    diagnosticTotal: 5,
    currentModule: 0,
    totalModules,
    weakAreas: [],
    strengths: [],
    modules: (syllabus?.modules || []).map((m) => m.title),
    tests: [],
    dailyTargets: syllabus ? buildDailyTargets(syllabus, assignment.startDate, assignment.dailyMinutes) : [],
    streakDays: 0,
    postScore: null,
    postAsked: 0,
    postTotal: 5,
    passed: false,
    scoreDelta: null,
    attempts: 0,
    updatedAt: new Date().toISOString(),
  };
  store.progress[key] = p;
  saveStore();
  return p;
}

function computeStreak(targets) {
  const doneDays = (targets || []).filter((t) => t.completed).length;
  return doneDays;
}

function createSyllabus(payload) {
  const store = loadStore();
  const modulesRaw = Array.isArray(payload.modules) ? payload.modules : [];
  const totalDays = Math.max(1, Number(payload.totalDays) || modulesRaw.length || 3);
  const modules = modulesRaw.length
    ? modulesRaw.map((m, idx) => ({
        number: idx + 1,
        title: String(m.title || `Module ${idx + 1}`).trim(),
        objective: String(m.objective || '').trim(),
        dayTarget: Number(m.dayTarget) || Math.min(idx + 1, totalDays),
        dailyGoal: String(m.dailyGoal || `Complete Module ${idx + 1} lesson & daily mini-test.`).trim(),
        quizQuestionsCount: Number(m.quizQuestionsCount) || 3,
      }))
    : [
        {
          number: 1,
          title: `Module 1: ${payload.topic || 'Core Foundations'}`,
          objective: 'Build core mental models.',
          dayTarget: 1,
          dailyGoal: 'Finish diagnostic & Module 1.',
          quizQuestionsCount: 3,
        },
      ];

  const syl = {
    id: makeId('syl'),
    title: String(payload.title || payload.topic || 'Untitled Syllabus').trim(),
    topic: String(payload.topic || payload.title || 'Engineering').trim(),
    description: String(payload.description || '').trim(),
    targetLevel: String(payload.targetLevel || 'All Levels').trim(),
    totalDays,
    passingScore: Math.max(1, Math.min(100, Number(payload.passingScore) || 80)),
    testFrequency: ['per_module', 'daily', 'every_2_days'].includes(payload.testFrequency)
      ? payload.testFrequency
      : 'daily',
    modules,
    createdAt: new Date().toISOString(),
  };
  store.syllabi.unshift(syl);
  saveStore();
  return syl;
}

function deleteSyllabus(id) {
  const store = loadStore();
  store.syllabi = store.syllabi.filter((s) => s.id !== id);
  saveStore();
}

function upsertLearner({ name, email, role }) {
  const store = loadStore();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) throw new Error('Learner email is required');
  let existing = store.learners.find((l) => l.email.toLowerCase() === cleanEmail);
  if (existing) {
    if (name) existing.name = String(name).trim();
    if (role) existing.role = String(role).trim();
    saveStore();
    return existing;
  }
  const learner = {
    id: makeId('lrn'),
    name: String(name || cleanEmail.split('@')[0]).trim(),
    email: cleanEmail,
    role: String(role || 'Engineer').trim(),
    createdAt: new Date().toISOString(),
  };
  store.learners.push(learner);
  saveStore();
  return learner;
}

function deleteLearner(id) {
  const store = loadStore();
  store.learners = store.learners.filter((l) => l.id !== id);
  store.groups.forEach((g) => {
    g.memberIds = (g.memberIds || []).filter((mid) => mid !== id);
  });
  saveStore();
}

function createGroup({ name, description, memberEmails }) {
  const store = loadStore();
  if (!name || !String(name).trim()) throw new Error('Group name is required');
  const memberIds = [];
  if (Array.isArray(memberEmails)) {
    for (const raw of memberEmails) {
      const email = String(raw || '').trim();
      if (!email) continue;
      const lrn = upsertLearner({ email });
      if (!memberIds.includes(lrn.id)) memberIds.push(lrn.id);
    }
  }
  const group = {
    id: makeId('grp'),
    name: String(name).trim(),
    description: String(description || '').trim(),
    memberIds,
    createdAt: new Date().toISOString(),
  };
  store.groups.unshift(group);
  saveStore();
  return group;
}

function addMembersToGroup(groupId, emailsOrIds) {
  const store = loadStore();
  const group = store.groups.find((g) => g.id === groupId);
  if (!group) throw new Error('Group not found');
  if (!Array.isArray(group.memberIds)) group.memberIds = [];

  for (const item of emailsOrIds || []) {
    const val = String(item || '').trim();
    if (!val) continue;
    let id = val;
    if (val.includes('@')) {
      id = upsertLearner({ email: val }).id;
    } else if (!store.learners.some((l) => l.id === val)) {
      continue;
    }
    if (!group.memberIds.includes(id)) group.memberIds.push(id);
  }
  saveStore();
  return group;
}

function deleteGroup(id) {
  const store = loadStore();
  store.groups = store.groups.filter((g) => g.id !== id);
  saveStore();
}

function createAssignment(payload) {
  const store = loadStore();
  const syllabus = store.syllabi.find((s) => s.id === payload.syllabusId);
  if (!syllabus) throw new Error('Syllabus not found');

  const assigneeType = payload.assigneeType === 'group' ? 'group' : 'individual';
  const startDate = payload.startDate || todayIso();
  const dueDate = payload.dueDate || addDaysIso(startDate, syllabus.totalDays || 3);
  const dailyMinutes = Math.max(10, Number(payload.dailyMinutes) || 30);
  const passingScore = Math.max(1, Math.min(100, Number(payload.passingScore) || syllabus.passingScore || 80));
  const testFrequency = payload.testFrequency || syllabus.testFrequency || 'daily';

  let targetLearnerIds = [];
  let groupId = null;
  let learnerId = null;

  if (assigneeType === 'group') {
    const group = store.groups.find((g) => g.id === payload.groupId);
    if (!group) throw new Error('Group not found');
    groupId = group.id;
    targetLearnerIds = [...(group.memberIds || [])];
  } else {
    const lrn = payload.learnerId
      ? store.learners.find((l) => l.id === payload.learnerId)
      : payload.learnerEmail
      ? upsertLearner({ name: payload.learnerName, email: payload.learnerEmail, role: payload.learnerRole })
      : null;
    if (!lrn) throw new Error('Select a learner or enter an email');
    learnerId = lrn.id;
    targetLearnerIds = [lrn.id];
  }

  const assignment = {
    id: makeId('asg'),
    syllabusId: syllabus.id,
    assigneeType,
    groupId,
    learnerId,
    startDate,
    dueDate,
    dailyMinutes,
    passingScore,
    testFrequency,
    status: 'active',
    createdAt: new Date().toISOString(),
  };

  store.assignments.unshift(assignment);
  saveStore();

  // Initialize progress & daily targets for every target learner
  targetLearnerIds.forEach((lid) => ensureProgress(assignment, lid));

  return { assignment, initializedCount: targetLearnerIds.length };
}

function deleteAssignment(id) {
  const store = loadStore();
  store.assignments = store.assignments.filter((a) => a.id !== id);
  Object.keys(store.progress).forEach((k) => {
    if (k.startsWith(`${id}:`)) delete store.progress[k];
  });
  saveStore();
}

function getLearnerContext(assignmentId, learnerId) {
  const store = loadStore();
  const assignment = store.assignments.find((a) => a.id === assignmentId);
  if (!assignment) return null;
  const syllabus = store.syllabi.find((s) => s.id === assignment.syllabusId);
  if (!syllabus) return null;
  const learner = store.learners.find((l) => l.id === learnerId) || null;
  const progress = ensureProgress(assignment, learnerId);
  return { assignment, syllabus, learner, progress };
}

function getAssignmentsForLearner(learnerIdOrEmail) {
  const store = loadStore();
  let learner = store.learners.find((l) => l.id === learnerIdOrEmail);
  if (!learner) {
    const email = String(learnerIdOrEmail || '').trim().toLowerCase();
    learner = store.learners.find((l) => l.email.toLowerCase() === email);
  }
  if (!learner) return { learner: null, items: [] };

  const learnerGroupIds = store.groups
    .filter((g) => (g.memberIds || []).includes(learner.id))
    .map((g) => g.id);

  const matched = store.assignments.filter(
    (a) =>
      (a.assigneeType === 'individual' && a.learnerId === learner.id) ||
      (a.assigneeType === 'group' && learnerGroupIds.includes(a.groupId))
  );

  const items = matched.map((a) => {
    const syllabus = store.syllabi.find((s) => s.id === a.syllabusId);
    const group = a.groupId ? store.groups.find((g) => g.id === a.groupId) : null;
    const progress = ensureProgress(a, learner.id);
    return { assignment: a, syllabus, group, progress };
  });

  return { learner, items };
}

function toggleDailyTarget(assignmentId, learnerId, day, completed) {
  const store = loadStore();
  const key = progressKey(assignmentId, learnerId);
  const p = store.progress[key];
  if (!p) throw new Error('Progress record not found');
  const t = (p.dailyTargets || []).find((d) => Number(d.day) === Number(day));
  if (!t) throw new Error('Daily target not found');
  t.completed = Boolean(completed);
  t.completedAt = t.completed ? new Date().toISOString() : null;
  p.streakDays = computeStreak(p.dailyTargets);
  p.updatedAt = new Date().toISOString();
  saveStore();
  return p;
}

function recordTestResult(assignmentId, learnerId, { type, score, moduleNumber, notes, passed }) {
  const store = loadStore();
  const assignment = store.assignments.find((a) => a.id === assignmentId);
  if (!assignment) throw new Error('Assignment not found');
  const p = ensureProgress(assignment, learnerId);
  const cleanScore = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  const threshold = Number(assignment.passingScore) || 80;
  const entry = {
    id: makeId('tst'),
    date: new Date().toISOString(),
    type: String(type || 'daily_check'),
    moduleNumber: moduleNumber ? Number(moduleNumber) : null,
    score: cleanScore,
    passed: typeof passed === 'boolean' ? passed : cleanScore >= threshold,
    notes: String(notes || '').slice(0, 200),
  };
  p.tests = Array.isArray(p.tests) ? p.tests : [];
  p.tests.push(entry);
  if (entry.type === 'diagnostic') p.diagnosticScore = cleanScore;
  if (entry.type === 'post_assessment') {
    p.postScore = cleanScore;
    p.passed = entry.passed;
    p.attempts = (p.attempts || 0) + 1;
    p.scoreDelta = p.diagnosticScore !== null ? cleanScore - p.diagnosticScore : null;
  }
  p.updatedAt = new Date().toISOString();
  saveStore();
  return p;
}

function syncProgressFromChat(assignmentId, learnerId, chatResult) {
  const store = loadStore();
  const assignment = store.assignments.find((a) => a.id === assignmentId);
  if (!assignment) return null;
  const p = ensureProgress(assignment, learnerId);

  if (chatResult.phase) p.phase = chatResult.phase;
  if (chatResult.topic) p.topic = chatResult.topic;
  if (chatResult.level) p.level = chatResult.level;
  if (chatResult.diagnosticAsked != null) p.diagnosticAsked = chatResult.diagnosticAsked;
  if (chatResult.currentModule != null) p.currentModule = chatResult.currentModule;
  if (chatResult.totalModules) p.totalModules = chatResult.totalModules;
  if (chatResult.postAsked != null) p.postAsked = chatResult.postAsked;
  if (Array.isArray(chatResult.weakAreas) && chatResult.weakAreas.length) p.weakAreas = chatResult.weakAreas;
  if (Array.isArray(chatResult.strengths) && chatResult.strengths.length) p.strengths = chatResult.strengths;
  if (Array.isArray(chatResult.modules) && chatResult.modules.length) p.modules = chatResult.modules;

  // Record milestone tests automatically
  const ev = chatResult.event;
  if (ev === 'DIAGNOSTIC_COMPLETE' && chatResult.diagnosticScore != null) {
    p.diagnosticScore = chatResult.diagnosticScore;
    p.tests.push({
      id: makeId('tst'),
      date: new Date().toISOString(),
      type: 'diagnostic',
      moduleNumber: null,
      score: chatResult.diagnosticScore,
      passed: true,
      notes: `Assessed level: ${chatResult.level || 'N/A'}`,
    });
  } else if (ev === 'QUIZ_COMPLETE' && chatResult.quizScore != null) {
    const threshold = Number(assignment.passingScore) || 80;
    p.tests.push({
      id: makeId('tst'),
      date: new Date().toISOString(),
      type: chatResult.quizType || 'module_quiz',
      moduleNumber: chatResult.activeModule || null,
      score: chatResult.quizScore,
      passed: chatResult.quizScore >= threshold,
      notes: chatResult.quizSummary || 'Frequent knowledge check',
    });
  } else if (ev === 'POST_ASSESSMENT_COMPLETE' && chatResult.postScore != null) {
    const threshold = Number(assignment.passingScore) || 80;
    p.postScore = chatResult.postScore;
    p.passed = chatResult.postScore >= threshold;
    p.attempts = (p.attempts || 0) + 1;
    p.scoreDelta = p.diagnosticScore !== null ? p.postScore - p.diagnosticScore : null;
    p.tests.push({
      id: makeId('tst'),
      date: new Date().toISOString(),
      type: 'post_assessment',
      moduleNumber: null,
      score: chatResult.postScore,
      passed: p.passed,
      notes: p.passed ? 'Passed mastery threshold' : 'Needs targeted review',
    });
  }

  p.updatedAt = new Date().toISOString();
  saveStore();
  return p;
}

function getAdminOverview() {
  const store = loadStore();
  const progressList = Object.values(store.progress);

  const diagScores = progressList.map((p) => p.diagnosticScore).filter((v) => typeof v === 'number');
  const postScores = progressList.map((p) => p.postScore).filter((v) => typeof v === 'number');
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null);

  let totalTargets = 0;
  let completedTargets = 0;
  let totalTests = 0;
  let passedLearners = 0;
  progressList.forEach((p) => {
    totalTargets += (p.dailyTargets || []).length;
    completedTargets += (p.dailyTargets || []).filter((t) => t.completed).length;
    totalTests += (p.tests || []).length;
    if (p.passed) passedLearners += 1;
  });

  // Ensure every group member on an active assignment has a progress record returned
  store.assignments.forEach((a) => {
    if (a.assigneeType === 'group' && a.groupId) {
      const grp = store.groups.find((g) => g.id === a.groupId);
      if (grp) (grp.memberIds || []).forEach((mid) => ensureProgress(a, mid));
    } else if (a.learnerId) {
      ensureProgress(a, a.learnerId);
    }
  });

  return {
    syllabi: store.syllabi,
    groups: store.groups,
    learners: store.learners,
    assignments: store.assignments,
    progress: Object.values(store.progress),
    stats: {
      syllabiCount: store.syllabi.length,
      groupsCount: store.groups.length,
      learnersCount: store.learners.length,
      assignmentsCount: store.assignments.length,
      avgDiagnosticScore: avg(diagScores),
      avgPostScore: avg(postScores),
      passRate: postScores.length ? Math.round((passedLearners / postScores.length) * 100) : null,
      totalTests,
      targetsCompleted: completedTargets,
      targetsTotal: totalTargets,
    },
  };
}

module.exports = {
  loadStore,
  createSyllabus,
  deleteSyllabus,
  upsertLearner,
  deleteLearner,
  createGroup,
  addMembersToGroup,
  deleteGroup,
  createAssignment,
  deleteAssignment,
  getLearnerContext,
  getAssignmentsForLearner,
  toggleDailyTarget,
  recordTestResult,
  syncProgressFromChat,
  getAdminOverview,
};
