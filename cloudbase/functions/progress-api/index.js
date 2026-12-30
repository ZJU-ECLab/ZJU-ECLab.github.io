'use strict';

// ECLab shared progress board — CloudBase (腾讯云开发) cloud function.
//
// The browser calls this function through the authenticated CloudBase Web SDK.
// The legacy HTTP 网关 route can remain attached, but requests without a
// verified CloudBase user context are rejected.
//
// Runtime: Nodejs (CloudBase 云函数). Entry: exports.main(event, context).
// The HTTP 网关 passes the request as `event` (path, httpMethod, headers, body,
// isBase64Encoded, queryStringParameters) and expects a { statusCode, headers,
// body } return value.
//
// Data lives in five admin-only collections:
//   projects          — one doc per project
//   project_members   — one doc per (project, member)
//   progress_entries  — one doc per progress entry
//   project_plans     — one todo item with a deadline per doc
//   member_identities — private CloudBase accounts -> stable roster member IDs
// Each doc keeps its own string `id` field (project-<uuid> / progress-<uuid>)
// so the client keeps keying on `id`, independent of CloudBase's own `_id`.

const tcb = require('@cloudbase/node-sdk');
const crypto = require('crypto');

const app = tcb.init({ env: process.env.CLOUDBASE_ENV || tcb.SYMBOL_CURRENT_ENV });
const db = app.database();

const COL_PROJECTS = 'projects';
const COL_MEMBERS = 'project_members';
const COL_ENTRIES = 'progress_entries';
const COL_PLANS = 'project_plans';
const COL_IDENTITIES = 'member_identities';

// Lab leader is auto-added to every project. Overridable via env LEADER_ID.
const DEFAULT_LEADER_ID = 'xia-fang';

// Allowed project status tags. The last one is the terminal "ended" state and
// is also implied whenever a project has an end_date.
const STATUSES = [
  '文献调研中',
  '实验设计中',
  '数据收集中',
  '数据分析中',
  '文章写作中',
  '投稿中',
  '已结束'
];
const DEFAULT_STATUS = STATUSES[0];
const ENDED_STATUS = STATUSES[STATUSES.length - 1];

// Strip this prefix off event.path. Set to your HTTP 网关 trigger path (触发
// 路径), e.g. if the trigger path is "/progress-api", requests arrive as
// "/progress-api/api/progress". Configurable via env HTTP_PATH_PREFIX.
const HTTP_PATH_PREFIX = (process.env.HTTP_PATH_PREFIX || '').replace(/\/+$/, '');

/* ---------- response helpers (Lambda-proxy shape) ---------- */

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
};

function reply(statusCode, data) {
  return {
    statusCode,
    headers: JSON_HEADERS,
    body: JSON.stringify(data)
  };
}

function json(data, status = 200) { return reply(status, data); }
function notFound(message) { return reply(404, { error: 'not_found', message: message || 'API route not found.' }); }
function badRequest(message) { return reply(400, { error: 'bad_request', message }); }
function unauthorized(message) { return reply(401, { error: 'unauthorized', message: message || 'Login required.' }); }
function forbidden(message) { return reply(403, { error: 'forbidden', message: message || 'Not a member of this project.' }); }
function conflict(message) { return reply(409, { error: 'conflict', message }); }
function methodNotAllowed() { return reply(405, { error: 'method_not_allowed', message: 'Method not allowed.' }); }

/* ---------- validation helpers (unchanged from Worker) ---------- */

function isDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function normalizePhone(value) {
  const digits = cleanText(value, 40).replace(/\D/g, '');
  if (/^1\d{10}$/.test(digits)) return `+86${digits}`;
  if (/^861\d{10}$/.test(digits)) return `+${digits}`;
  return '';
}

function makeId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function leaderId() {
  return (process.env.LEADER_ID ? String(process.env.LEADER_ID) : DEFAULT_LEADER_ID).trim();
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

/* ---------- authenticated roster identity ---------- */

function callerIdentity(context) {
  const cloudContext = tcb.getCloudbaseContext(context) || {};
  return {
    uid: cleanText(cloudContext.TCB_UUID, 160),
    loginType: cleanText(cloudContext.LOGINTYPE, 80),
    isAnonymous: String(cloudContext.TCB_ISANONYMOUS_USER || '').toLowerCase() === 'true' ||
      String(cloudContext.LOGINTYPE || '').toUpperCase() === 'ANONYMOUS'
  };
}

async function findIdentities(where) {
  // A second match is an ambiguous binding. Never choose a member by row order.
  const res = await db.collection(COL_IDENTITIES).where(where).limit(2).get();
  return res.data || [];
}

function profileUid(userInfo) {
  if (!userInfo) return '';
  return cleanText(userInfo.uid || userInfo.uuid || userInfo.Uid || userInfo.UUID || userInfo.sub, 160);
}

function acceptsEmailProfile(userInfo) {
  // The Node SDK normally returns only a login email. Honor explicit
  // verification flags on directory versions that include them.
  if (!userInfo) return false;
  const verified = userInfo.emailVerified ?? userInfo.email_verified ?? userInfo.EmailVerified;
  return verified == null || verified === true || verified === 'true' || verified === 1;
}

async function verifyEmailClaim(uid, email) {
  // The admin directory's login email belongs to the platform-injected UID.
  // Never use a display name, username or editable profile metadata as proof.
  const auth = app.auth();
  try {
    const { userInfo } = await auth.queryUserInfo({ uid });
    const returnedUid = profileUid(userInfo);
    if (!acceptsEmailProfile(userInfo) || (returnedUid && returnedUid !== uid)) return false;
    const address = userInfo.email || userInfo.Email;
    if (address) return normalizeEmail(address) === email;

    // Some Auth v2 profiles omit the login address on lookup by UID.
    const reverse = await auth.queryUserInfo({ platform: 'EMAIL', platformId: email });
    return acceptsEmailProfile(reverse.userInfo) && profileUid(reverse.userInfo) === uid;
  } catch (_) {
    return false;
  }
}

function profilePhone(userInfo) {
  if (!userInfo) return '';
  return normalizePhone(
    userInfo.phone || userInfo.Phone || userInfo.phoneNumber ||
    userInfo.phone_number || userInfo.mobile || userInfo.mobilePhone ||
    userInfo.mobile_phone
  );
}

async function verifyPhoneClaim(uid, phone) {
  const compact = normalizePhone(phone);
  if (!compact) return false;

  // Start from the platform-injected UID and inspect that exact CloudBase
  // account. This avoids relying on PHONE reverse lookup, which is not
  // consistent across Auth v2 account-directory formats.
  try {
    const result = await app.auth().queryUserInfo({ uid });
    const userInfo = result && result.userInfo;
    const returnedUid = profileUid(userInfo);
    if ((!returnedUid || returnedUid === uid) && profilePhone(userInfo) === compact) {
      return true;
    }
  } catch (_) {
    // Retain reverse lookup below for older CloudBase environments.
  }

  // CloudBase's SMS user directory currently stores mainland numbers as the
  // raw 11 digits, while older examples use compact or spaced +86 forms. Try
  // all three and require the returned UUID to equal the platform-injected
  // caller UUID before accepting the claim.
  const variants = [
    compact.replace(/^\+86/, ''),
    compact,
    compact.replace(/^\+86/, '+86 ')
  ];
  for (const candidate of variants) {
    try {
      const result = await app.auth().queryUserInfo({
        platform: 'PHONE',
        platformId: candidate
      });
      if (profileUid(result && result.userInfo) === uid) return true;
    } catch (_) {
      // Try the alternate canonical spelling before rejecting the claim.
    }
  }
  return false;
}

async function bindAccount(doc, uid, field, uidField) {
  if (doc[uidField]) return doc[uidField] === uid;

  // Only claim the still-empty slot for this exact address and member. A
  // parallel sign-in or an administrator's edit must not overwrite a binding.
  const result = await db.collection(COL_IDENTITIES).where({
    _id: doc._id,
    member_id: doc.member_id,
    [field]: doc[field],
    [uidField]: doc[uidField] === undefined ? db.command.exists(false) : doc[uidField]
  }).update({ [uidField]: uid, updated_at: new Date().toISOString() });
  return result.updated === 1;
}

async function resolveAuthenticatedMember(context, claims) {
  const caller = callerIdentity(context);
  if (!caller.uid || caller.isAnonymous) {
    return { response: unauthorized('请先使用邮箱登录。') };
  }

  // Email sign-in can create a different CloudBase UID from SMS sign-in.
  // Keep both on the same private identity row, with the same roster member ID.
  const linked = await findIdentities(db.command.or([
    { email_auth_uid: caller.uid }, { auth_uid: caller.uid }
  ]));
  if (linked.length > 1) return { response: conflict('账号关联了多名成员，请联系管理员。') };
  let identity = linked[0];

  // Only /auth/me can enroll an account. Other routes only use the saved UID.
  const email = normalizeEmail(claims && claims.email);
  const phone = normalizePhone(claims && claims.phone);
  if (claims && claims.email && !email) return { response: badRequest('邮箱地址无效。') };
  if (email && phone) return { response: badRequest('请只选择一种登录方式。') };
  if (email || phone) {
    const field = email ? 'email' : 'phone_e164';
    const uidField = email ? 'email_auth_uid' : 'auth_uid';
    const value = email || phone;
    if (identity && identity[field] !== value) {
      return { response: conflict('此账号已关联其他成员信息，请联系管理员。') };
    }
    if (!identity || identity[uidField] !== caller.uid) {
      const verified = email
        ? await verifyEmailClaim(caller.uid, email)
        : await verifyPhoneClaim(caller.uid, phone);
      if (!verified) return { response: forbidden('无法验证当前登录账号，请重新登录。') };

      const matches = await findIdentities({ [field]: value });
      if (matches.length !== 1 || !cleanText(matches[0].member_id, 120)) {
        return { response: forbidden('未找到唯一的实验室成员记录，请联系管理员。') };
      }
      identity = matches[0];
      if (!(await bindAccount(identity, caller.uid, field, uidField))) {
        return { response: conflict('此成员身份已绑定到另一个账号，请联系管理员。') };
      }
    }
  }

  const memberId = cleanText(identity && identity.member_id, 120);
  if (!memberId) return { response: forbidden('此账号尚未关联实验室成员。') };
  return { caller, memberId };
}

/* ---------- row -> client shape ---------- */

function projectFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    status: row.status || DEFAULT_STATUS,
    startDate: row.start_date,
    endDate: row.end_date || null,
    createdBy: row.created_by,
    members: [],
    progress: [],
    plans: []
  };
}

function entryFromRow(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    authorId: row.author_id,
    startDate: row.start_date,
    endDate: row.end_date,
    note: row.note
  };
}

function planFromRow(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    authorId: row.author_id,
    deadline: row.deadline,
    text: row.text,
    completed: !!row.completed,
    completedAt: row.completed_at || null
  };
}

/* ---------- DB helpers ---------- */

async function getProjectDoc(projectId) {
  const res = await db.collection(COL_PROJECTS).where({ id: projectId }).limit(1).get();
  return (res.data && res.data[0]) || null;
}

async function isMember(projectId, memberId) {
  if (!memberId) return false;
  const res = await db.collection(COL_MEMBERS)
    .where({ project_id: projectId, member_id: memberId }).limit(1).get();
  return !!(res.data && res.data.length);
}

async function addMember(projectId, memberId, addedBy) {
  // Emulate "insert or ignore": skip if the pair already exists.
  const existing = await db.collection(COL_MEMBERS)
    .where({ project_id: projectId, member_id: memberId }).limit(1).get();
  if (existing.data && existing.data.length) return;
  await db.collection(COL_MEMBERS).add({
    project_id: projectId,
    member_id: memberId,
    added_by: addedBy || '',
    created_at: new Date().toISOString()
  });
}

/* ---------- handlers (ported 1:1 from the Worker) ---------- */

async function listProjects() {
  const [projectRes, memberRes, entryRes, planRes] = await Promise.all([
    db.collection(COL_PROJECTS).limit(1000).get(),
    db.collection(COL_MEMBERS).limit(1000).get(),
    db.collection(COL_ENTRIES).limit(1000).get(),
    db.collection(COL_PLANS).limit(1000).get()
  ]);

  const projectRows = (projectRes.data || []).slice().sort((a, b) => {
    // Active first (null end_date sorts as far-future), newest start first.
    const ae = a.end_date || '9999-12-31';
    const be = b.end_date || '9999-12-31';
    if (ae !== be) return be < ae ? -1 : 1;
    return (b.start_date || '') < (a.start_date || '') ? -1 : 1;
  });

  const projects = projectRows.map(projectFromRow);
  const byId = new Map(projects.map((project) => [project.id, project]));

  for (const row of memberRes.data || []) {
    const project = byId.get(row.project_id);
    if (project) project.members.push(row.member_id);
  }
  const entryRows = (entryRes.data || []).slice().sort((a, b) => {
    return (b.start_date || '') < (a.start_date || '') ? -1 : 1;
  });
  for (const row of entryRows) {
    const project = byId.get(row.project_id);
    if (project) project.progress.push(entryFromRow(row));
  }
  const planRows = (planRes.data || []).slice().sort((a, b) => {
    if (!!a.completed !== !!b.completed) return a.completed ? 1 : -1;
    if ((a.deadline || '') !== (b.deadline || '')) {
      return (a.deadline || '') < (b.deadline || '') ? -1 : 1;
    }
    return (a.created_at || '') < (b.created_at || '') ? -1 : 1;
  });
  for (const row of planRows) {
    const project = byId.get(row.project_id);
    if (project) project.plans.push(planFromRow(row));
  }
  return json({ projects });
}

async function createProject(body, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const name = cleanText(body.name, 120);
  const startDate = cleanText(body.startDate, 10);
  if (!name) return badRequest('Project name is required.');
  if (!isDate(startDate)) return badRequest('startDate must be YYYY-MM-DD.');

  const id = makeId('project');
  await db.collection(COL_PROJECTS).add({
    id,
    name,
    status: DEFAULT_STATUS,
    start_date: startDate,
    end_date: null,
    created_by: memberId,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  });

  await addMember(id, memberId, memberId);
  const leader = leaderId();
  if (leader && leader !== memberId) await addMember(id, leader, 'system');

  const members = leader && leader !== memberId ? [memberId, leader] : [memberId];
  return json({
    project: {
      id, name, status: DEFAULT_STATUS, startDate,
      endDate: null, createdBy: memberId, members, progress: [], plans: []
    }
  }, 201);
}

async function endProject(body, projectId, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const endDate = cleanText(body.endDate, 10);
  if (!isDate(endDate)) return badRequest('endDate must be YYYY-MM-DD.');
  if (!(await isMember(projectId, memberId))) return forbidden();

  const doc = await getProjectDoc(projectId);
  if (!doc) return notFound('Project not found.');
  await db.collection(COL_PROJECTS).doc(doc._id).update({
    end_date: endDate, status: ENDED_STATUS, updated_at: new Date().toISOString()
  });
  return json({ ok: true, status: ENDED_STATUS, endDate });
}

async function setProjectStatus(body, projectId, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const status = cleanText(body.status, 40);
  if (STATUSES.indexOf(status) === -1) return badRequest('Unknown status.');
  if (!(await isMember(projectId, memberId))) return forbidden();

  const doc = await getProjectDoc(projectId);
  if (!doc) return notFound('Project not found.');

  const ended = status === ENDED_STATUS;
  const endDate = ended ? todayISO() : null;
  await db.collection(COL_PROJECTS).doc(doc._id).update({
    status, end_date: endDate, updated_at: new Date().toISOString()
  });
  return json({ ok: true, status, endDate });
}

async function renameProject(body, projectId, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const name = cleanText(body.name, 120);
  if (!name) return badRequest('Project name is required.');
  if (!(await isMember(projectId, memberId))) return forbidden();

  const doc = await getProjectDoc(projectId);
  if (!doc) return notFound('Project not found.');
  await db.collection(COL_PROJECTS).doc(doc._id).update({
    name, updated_at: new Date().toISOString()
  });
  return json({ ok: true, name });
}

async function deleteProject(projectId, memberId) {
  if (!(await isMember(projectId, memberId))) return forbidden();

  const doc = await getProjectDoc(projectId);
  if (!doc) return notFound('Project not found.');

  // No FK cascade in a document DB — remove children explicitly.
  await db.collection(COL_PROJECTS).doc(doc._id).remove();
  await db.collection(COL_MEMBERS).where({ project_id: projectId }).remove();
  await db.collection(COL_ENTRIES).where({ project_id: projectId }).remove();
  await db.collection(COL_PLANS).where({ project_id: projectId }).remove();
  return json({ ok: true });
}

async function addProjectMember(body, projectId, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const inviteId = cleanText(body.inviteId, 120);
  if (!inviteId) return badRequest('inviteId is required.');
  if (!(await isMember(projectId, memberId))) return forbidden();

  const doc = await getProjectDoc(projectId);
  if (!doc) return notFound('Project not found.');

  await addMember(projectId, inviteId, memberId);
  return json({ ok: true, memberId: inviteId });
}

async function removeProjectMember(projectId, targetId, memberId) {
  if (!(await isMember(projectId, memberId))) return forbidden();
  if (targetId === leaderId()) {
    return badRequest('The lab leader cannot be removed from a project.');
  }

  await db.collection(COL_MEMBERS)
    .where({ project_id: projectId, member_id: targetId }).remove();
  return json({ ok: true });
}

async function createProgressEntry(body, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const projectId = cleanText(body.projectId, 160);
  const startDate = cleanText(body.startDate, 10);
  const endDate = cleanText(body.endDate, 10);
  const note = cleanText(body.note, 2000);
  if (!projectId) return badRequest('projectId is required.');
  if (!isDate(startDate) || !isDate(endDate)) return badRequest('Dates must be YYYY-MM-DD.');
  if (startDate > endDate) return badRequest('startDate must be before endDate.');
  if (!note) return badRequest('note is required.');
  if (!(await isMember(projectId, memberId))) return forbidden();

  const doc = await getProjectDoc(projectId);
  if (!doc) return notFound('Project not found.');

  const id = makeId('progress');
  await db.collection(COL_ENTRIES).add({
    id,
    project_id: projectId,
    author_id: memberId,
    start_date: startDate,
    end_date: endDate,
    note,
    created_at: new Date().toISOString()
  });
  return json({ entry: { id, projectId, authorId: memberId, startDate, endDate, note } }, 201);
}

async function updateProgressEntry(body, entryId, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const startDate = cleanText(body.startDate, 10);
  const endDate = cleanText(body.endDate, 10);
  const note = cleanText(body.note, 2000);
  if (!isDate(startDate) || !isDate(endDate)) return badRequest('Dates must be YYYY-MM-DD.');
  if (startDate > endDate) return badRequest('startDate must be before endDate.');
  if (!note) return badRequest('note is required.');

  const res = await db.collection(COL_ENTRIES).where({ id: entryId }).limit(1).get();
  const entry = res.data && res.data[0];
  if (!entry) return notFound('Progress entry not found.');
  if (!(await isMember(entry.project_id, memberId))) return forbidden();

  await db.collection(COL_ENTRIES).doc(entry._id).update({
    start_date: startDate, end_date: endDate, note, updated_at: new Date().toISOString()
  });
  return json({
    entry: {
      id: entryId,
      projectId: entry.project_id,
      authorId: entry.author_id,
      startDate, endDate, note
    }
  });
}

async function deleteProgressEntry(entryId, memberId) {
  const res = await db.collection(COL_ENTRIES).where({ id: entryId }).limit(1).get();
  const entry = res.data && res.data[0];
  if (!entry) return notFound('Progress entry not found.');
  if (!(await isMember(entry.project_id, memberId))) return forbidden();

  await db.collection(COL_ENTRIES).doc(entry._id).remove();
  return json({ ok: true });
}

async function createPlan(body, memberId) {
  if (!body) return badRequest('Invalid JSON body.');
  const projectId = cleanText(body.projectId, 160);
  const deadline = cleanText(body.deadline, 10);
  const text = cleanText(body.text, 500);
  if (!projectId) return badRequest('projectId is required.');
  if (!isDate(deadline)) return badRequest('deadline must be YYYY-MM-DD.');
  if (!text) return badRequest('text is required.');
  if (!(await isMember(projectId, memberId))) return forbidden();

  const doc = await getProjectDoc(projectId);
  if (!doc) return notFound('Project not found.');

  const id = makeId('plan');
  await db.collection(COL_PLANS).add({
    id,
    project_id: projectId,
    author_id: memberId,
    deadline,
    text,
    completed: false,
    completed_at: null,
    created_at: new Date().toISOString()
  });
  return json({
    plan: {
      id, projectId, authorId: memberId, deadline, text,
      completed: false, completedAt: null
    }
  }, 201);
}

async function updatePlan(body, planId, memberId) {
  if (!body || typeof body.completed !== 'boolean') {
    return badRequest('completed must be a boolean.');
  }

  const res = await db.collection(COL_PLANS).where({ id: planId }).limit(1).get();
  const plan = res.data && res.data[0];
  if (!plan) return notFound('Plan not found.');
  if (!(await isMember(plan.project_id, memberId))) return forbidden();

  const completedAt = body.completed ? new Date().toISOString() : null;
  await db.collection(COL_PLANS).doc(plan._id).update({
    completed: body.completed,
    completed_at: completedAt,
    updated_at: new Date().toISOString()
  });
  return json({
    plan: {
      id: plan.id,
      projectId: plan.project_id,
      authorId: plan.author_id,
      deadline: plan.deadline,
      text: plan.text,
      completed: body.completed,
      completedAt
    }
  });
}

async function deletePlan(planId, memberId) {
  const res = await db.collection(COL_PLANS).where({ id: planId }).limit(1).get();
  const plan = res.data && res.data[0];
  if (!plan) return notFound('Plan not found.');
  if (!(await isMember(plan.project_id, memberId))) return forbidden();

  await db.collection(COL_PLANS).doc(plan._id).remove();
  return json({ ok: true });
}

/* ---------- HTTP event parsing ---------- */

function parseBody(event) {
  if (!event || event.body == null || event.body === '') return null;
  let raw = event.body;
  if (event.isBase64Encoded) {
    try { raw = Buffer.from(raw, 'base64').toString('utf8'); } catch (_) { return null; }
  }
  if (typeof raw === 'object') return raw; // already parsed by the platform
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function requestPath(event) {
  let path = (event && (event.path || (event.requestContext && event.requestContext.path))) || '/';
  if (HTTP_PATH_PREFIX && path.indexOf(HTTP_PATH_PREFIX) === 0) {
    path = path.slice(HTTP_PATH_PREFIX.length) || '/';
  }
  return path.replace(/\/+$/, '') || '/';
}

function requestMethod(event) {
  const m = (event && (event.httpMethod || (event.requestContext && event.requestContext.httpMethod))) || 'GET';
  return String(m).toUpperCase();
}

async function route(event, context) {
  const path = requestPath(event);
  const method = requestMethod(event);
  const body = (method === 'GET' || method === 'OPTIONS') ? null : parseBody(event);

  if (method === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };

  if (path === '/api/progress/auth/me') {
    if (method !== 'GET' && method !== 'POST') return methodNotAllowed();
    const identity = await resolveAuthenticatedMember(context, body);
    if (identity.response) return identity.response;
    return json({
      memberId: identity.memberId,
      loginType: identity.caller.loginType || ''
    });
  }

  const identity = await resolveAuthenticatedMember(context);
  if (identity.response) return identity.response;
  const memberId = identity.memberId;

  if (path === '/api/progress' || path === '/api/progress/projects') {
    if (method === 'GET') return listProjects();
    if (method === 'POST') return createProject(body, memberId);
    return methodNotAllowed();
  }

  if (path === '/api/progress/entries') {
    if (method === 'POST') return createProgressEntry(body, memberId);
    return methodNotAllowed();
  }

  const entryMatch = path.match(/^\/api\/progress\/entries\/([^/]+)$/);
  if (entryMatch) {
    if (method === 'PATCH') {
      return updateProgressEntry(body, decodeURIComponent(entryMatch[1]), memberId);
    }
    if (method === 'DELETE') {
      return deleteProgressEntry(decodeURIComponent(entryMatch[1]), memberId);
    }
    return methodNotAllowed();
  }

  if (path === '/api/progress/plans') {
    if (method === 'POST') return createPlan(body, memberId);
    return methodNotAllowed();
  }

  const planMatch = path.match(/^\/api\/progress\/plans\/([^/]+)$/);
  if (planMatch) {
    if (method === 'PATCH') {
      return updatePlan(body, decodeURIComponent(planMatch[1]), memberId);
    }
    if (method === 'DELETE') {
      return deletePlan(decodeURIComponent(planMatch[1]), memberId);
    }
    return methodNotAllowed();
  }

  const nameMatch = path.match(/^\/api\/progress\/projects\/([^/]+)\/name$/);
  if (nameMatch) {
    if (method === 'PATCH') {
      return renameProject(body, decodeURIComponent(nameMatch[1]), memberId);
    }
    return methodNotAllowed();
  }

  const statusMatch = path.match(/^\/api\/progress\/projects\/([^/]+)\/status$/);
  if (statusMatch) {
    if (method === 'PATCH') {
      return setProjectStatus(body, decodeURIComponent(statusMatch[1]), memberId);
    }
    return methodNotAllowed();
  }

  const memberMatch = path.match(/^\/api\/progress\/projects\/([^/]+)\/members\/([^/]+)$/);
  if (memberMatch) {
    if (method === 'DELETE') {
      return removeProjectMember(
        decodeURIComponent(memberMatch[1]), decodeURIComponent(memberMatch[2]), memberId);
    }
    return methodNotAllowed();
  }

  const membersMatch = path.match(/^\/api\/progress\/projects\/([^/]+)\/members$/);
  if (membersMatch) {
    if (method === 'POST') {
      return addProjectMember(body, decodeURIComponent(membersMatch[1]), memberId);
    }
    return methodNotAllowed();
  }

  const projectMatch = path.match(/^\/api\/progress\/projects\/([^/]+)$/);
  if (projectMatch) {
    const id = decodeURIComponent(projectMatch[1]);
    if (method === 'PATCH') return endProject(body, id, memberId);
    if (method === 'DELETE') return deleteProject(id, memberId);
    return methodNotAllowed();
  }

  return notFound();
}

exports.main = async function (event, context) {
  try {
    return await route(event, context);
  } catch (error) {
    return reply(500, {
      error: 'server_error',
      message: error && error.message ? error.message : 'Unexpected error.'
    });
  }
};
