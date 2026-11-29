/* دكاترة الامتياز — MVP بدون سيرفر، كل البيانات في localStorage */
'use strict';

var STORAGE_KEY = 'imtiaz_doctors_v1';

var VIOLATIONS = {
  refused_after_confirm: { points: 3, label: 'رفض بعد التأكيد النهائي' },
  no_show: { points: 3, label: 'عدم حضور بعد التأكيد' },
  late_cancel: { points: 2, label: 'إلغاء متأخر (قبل الامتحان بأقل من 24 ساعة)' },
  rude: { points: 2, label: 'إساءة في التعامل' },
  late_over_hour: { points: 1, label: 'تأخير أكثر من ساعة' }
};

var STAGES = ['طلب', 'تأكيد', 'تذكير', 'حضور'];

function isoDatePlus(days) {
  var d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function seedPatients() {
  return [
    { id: 'p1', name: 'أ. محمود ع.', diag: 'سكر', area: 'القاهرة', district: 'مدينة نصر', commitment: 95, points: 0, times: 'السبت والأحد صباحاً', status: 'متاح' },
    { id: 'p2', name: 'أم أحمد', diag: 'ضغط', area: 'الجيزة', district: 'الدقي', commitment: 90, points: 0, times: 'الأحد والثلاثاء مساءً', status: 'متاح' },
    { id: 'p3', name: 'أ. سيد م.', diag: 'باطنة', area: 'القاهرة', district: 'المعادي', commitment: 88, points: 0, times: 'الاثنين والأربعاء صباحاً', status: 'متاح' },
    { id: 'p4', name: 'الحاجة فاطمة', diag: 'سكر', area: 'القليوبية', district: 'بنها', commitment: 92, points: 0, times: 'السبت صباحاً', status: 'متاح' },
    { id: 'p5', name: 'أ. كريم ح.', diag: 'قلب', area: 'الإسكندرية', district: 'سموحة', commitment: 85, points: 0, times: 'الجمعة والسبت مساءً', status: 'متاح' },
    { id: 'p6', name: 'أ. منى س.', diag: 'ضغط', area: 'القاهرة', district: 'شبرا', commitment: 78, points: 0, times: 'الأحد صباحاً', status: 'متاح' },
    { id: 'p7', name: 'أ. حسن ع.', diag: 'باطنة', area: 'الجيزة', district: 'فيصل', commitment: 70, points: 2, times: 'الثلاثاء صباحاً', status: 'متاح' },
    { id: 'p8', name: 'أ. رمضان أ.', diag: 'سكر', area: 'القاهرة', district: 'عين شمس', commitment: 40, points: 3, times: '—', status: 'محظور مؤقتاً 30 يوم' }
  ];
}

function createState() {
  return {
    doctorName: 'د. أحمد محمد — امتياز، جامعة القاهرة',
    examDate: isoDatePlus(7),
    specialty: 'باطنة',
    neededDiag: 'سكر',
    casesNeeded: 1,
    patients: seedPatients(),
    agreements: [],
    chats: {},
    reports: [],
    seq: 1
  };
}

function loadState() {
  try {
    if (typeof localStorage !== 'undefined') {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var s = JSON.parse(raw);
        if (s && s.patients) return s;
      }
    }
  } catch (e) { /* تجاهل وابدأ من جديد */ }
  return createState();
}

function saveState(state) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) { /* تجاهل */ }
}

/* ---------- نظام البلوك المتدرج ---------- */
function blockStatus(points) {
  if (points >= 5) return { level: 'دائم', label: '⛔ بلوك دائم', cls: 'badge-block' };
  if (points >= 3) return { level: 'مؤقت 30 يوم', label: '🚫 بلوك مؤقت 30 يوم', cls: 'badge-block' };
  if (points >= 1) return { level: 'إنذار', label: '⚠️ إنذار رسمي', cls: 'badge-warn' };
  return { level: 'سليم', label: '✅ سليم', cls: 'badge-ok' };
}

function applyPointsToPatient(state, patient) {
  var bs = blockStatus(patient.points);
  if (bs.level === 'دائم') patient.status = 'محظور دائماً';
  else if (bs.level === 'مؤقت 30 يوم') patient.status = 'محظور مؤقتاً 30 يوم';
  else patient.status = 'متاح';
  return bs;
}

/* ---------- التذكيرات والعد التنازلي ---------- */
function daysUntilExam(state, now) {
  var today = now ? new Date(now) : new Date();
  today.setHours(0, 0, 0, 0);
  var exam = new Date(state.examDate + 'T00:00:00');
  return Math.round((exam - today) / 86400000);
}

function remindersFor(state) {
  var exam = new Date(state.examDate + 'T00:00:00');
  function fmt(d) { return d.toISOString().slice(0, 10); }
  var r = [];
  r.push({ label: 'تأكيد عند الاتفاق', date: fmt(new Date()) });
  var d3 = new Date(exam); d3.setDate(d3.getDate() - 3);
  r.push({ label: 'تذكير قبل الامتحان بـ 3 أيام', date: fmt(d3) });
  var d1 = new Date(exam); d1.setDate(d1.getDate() - 1);
  r.push({ label: 'تذكير قبل الامتحان بيوم + زرار تأكيد حضور', date: fmt(d1) });
  r.push({ label: 'تذكير صباح يوم الامتحان', date: fmt(exam) });
  return r;
}

/* ---------- الحالات ---------- */
function filterPatients(state, q, diag, area, minCommit) {
  q = (q || '').trim();
  return state.patients.filter(function (p) {
    if (q && p.name.indexOf(q) === -1 && (p.area + ' ' + p.district).indexOf(q) === -1) return false;
    if (diag && p.diag !== diag) return false;
    if (area && p.area !== area) return false;
    if (minCommit && p.commitment < minCommit) return false;
    return true;
  });
}

function findPatient(state, id) {
  return state.patients.find(function (p) { return p.id === id; });
}

/* ---------- الحجز والاتفاقات ---------- */
function bookPatient(state, patientId) {
  var p = findPatient(state, patientId);
  if (!p) return { ok: false, error: 'الحالة غير موجودة' };
  if (p.status.indexOf('محظور') === 0) return { ok: false, error: 'هذه الحالة محظورة حالياً ولا يمكن حجزها' };
  var existing = state.agreements.find(function (a) { return a.patientId === patientId && a.stage !== 'ملغي'; });
  if (existing) return { ok: false, error: 'يوجد اتفاق قائم مع هذه الحالة بالفعل' };
  var ag = {
    id: 'ag' + (state.seq++),
    patientId: patientId,
    patientName: p.name,
    diag: p.diag,
    examDate: state.examDate,
    stage: 'طلب',
    stageIndex: 0,
    created: new Date().toISOString().slice(0, 10),
    rating: null
  };
  state.agreements.push(ag);
  state.chats[ag.id] = [{ from: 'system', text: 'تم إنشاء طلب الحجز مع ' + p.name + ' — في انتظار تأكيد الطرفين.' }];
  return { ok: true, agreement: ag };
}

function confirmAgreement(state, agreementId) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (ag.stageIndex >= 1) return { ok: false, error: 'الاتفاق مؤكد بالفعل' };
  ag.stage = 'تأكيد';
  ag.stageIndex = 1;
  state.chats[ag.id].push({ from: 'system', text: '✅ تم تأكيد الطرفين — التواصل الآن من الشات الداخلي، ورقم التليفون يظهر بعد التأكيد.' });
  return { ok: true, agreement: ag };
}

function confirmAttendance(state, agreementId) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (ag.stageIndex < 1) return { ok: false, error: 'لازم تأكيد الاتفاق الأول' };
  ag.stage = 'حضور';
  ag.stageIndex = 3;
  state.chats[ag.id].push({ from: 'system', text: '✅ تم تأكيد حضور الحالة يوم الامتحان.' });
  return { ok: true, agreement: ag };
}

function rateAgreement(state, agreementId, stars) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  ag.rating = stars;
  return { ok: true, agreement: ag };
}

/* ---------- الشات ---------- */
var PATIENT_REPLIES = [
  'تمام يا دكتور، أنا متاح في المعاد ده إن شاء الله.',
  'شكراً لحضرتك، هكون موجود في المستشفى في المعاد المتفق عليه.',
  'ممكن تأكدلي المكان بالظبط؟'
];

function sendChatMessage(state, agreementId, text, from) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  text = (text || '').trim();
  if (!text) return { ok: false, error: 'اكتب رسالة أولاً' };
  if (!state.chats[agreementId]) state.chats[agreementId] = [];
  state.chats[agreementId].push({ from: from || 'doctor', text: text });
  return { ok: true };
}

function patientAutoReply(state, agreementId) {
  var msgs = state.chats[agreementId] || [];
  var reply = PATIENT_REPLIES[msgs.length % PATIENT_REPLIES.length];
  msgs.push({ from: 'patient', text: reply });
  return reply;
}

/* ---------- البلاغات والرد ---------- */
function reportViolation(state, patientId, type, details) {
  var p = findPatient(state, patientId);
  if (!p) return { ok: false, error: 'الحالة غير موجودة' };
  var v = VIOLATIONS[type];
  if (!v) return { ok: false, error: 'نوع المخالفة غير صحيح' };
  p.points += v.points;
  var bs = applyPointsToPatient(state, p);
  var rep = {
    id: 'rep' + (state.seq++),
    patientId: patientId,
    patientName: p.name,
    type: type,
    label: v.label,
    points: v.points,
    totalPoints: p.points,
    action: bs.level,
    details: details || '',
    response: '',
    date: new Date().toISOString().slice(0, 10)
  };
  state.reports.push(rep);
  return { ok: true, report: rep, block: bs };
}

function respondToReport(state, reportId, text) {
  var rep = state.reports.find(function (r) { return r.id === reportId; });
  if (!rep) return { ok: false, error: 'البلاغ غير موجود' };
  text = (text || '').trim();
  if (!text) return { ok: false, error: 'اكتب توضيحك أولاً' };
  rep.response = text;
  return { ok: true, report: rep };
}

/* ---------- تسجيل متطوع ---------- */
function registerVolunteer(state, data) {
  if (!data || !data.name || !data.name.trim()) return { ok: false, error: 'اكتب الاسم الأول' };
  if (!data.consent) return { ok: false, error: 'لازم توافق صراحةً على المشاركة قبل التسجيل' };
  var p = {
    id: 'p' + Date.now().toString(36),
    name: 'أ. ' + data.name.trim() + ' (متطوع جديد)',
    diag: data.diag || 'باطنة',
    area: data.area || 'القاهرة',
    district: data.area || 'القاهرة',
    commitment: 100,
    points: 0,
    times: data.times || 'حسب الاتفاق',
    status: 'متاح'
  };
  state.patients.push(p);
  return { ok: true, patient: p };
}

/* ---------- واجهة المتصفح ---------- */
var state = null;

function el(id) { return document.getElementById(id); }
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('active', t.dataset.tab === name); });
  document.querySelectorAll('.screen').forEach(function (s) { s.classList.toggle('hidden', s.id !== 'screen-' + name); });
  if (name === 'chat') renderChat();
  if (name === 'agreements') renderAgreements();
}

function renderHome() {
  var d = daysUntilExam(state);
  el('countNum').textContent = d >= 0 ? d : 0;
  el('countUnit').textContent = d === 1 ? 'يوم واحد متبقٍ' : 'يوم متبقٍ';
  el('examDateInput').value = state.examDate;
  el('specialtyInput').value = state.specialty;
  el('neededInput').value = state.neededDiag;
  el('casesNeededInput').value = state.casesNeeded;
  el('statAgreements').textContent = state.agreements.length;
  el('statConfirmed').textContent = state.agreements.filter(function (a) { return a.stageIndex >= 1; }).length;
  el('statAvailable').textContent = state.patients.filter(function (p) { return p.status === 'متاح'; }).length;
  el('statBlocked').textContent = state.patients.filter(function (p) { return p.status.indexOf('محظور') === 0; }).length;
  el('remindersList').innerHTML = remindersFor(state).map(function (r) {
    return '<li>⏰ <strong>' + esc(r.label) + '</strong> — ' + esc(r.date) + '</li>';
  }).join('');
}

function renderPatients() {
  var q = el('searchInput').value;
  var list = filterPatients(state, q, el('filterDiag').value, el('filterArea').value, parseInt(el('filterCommit').value || '0', 10));
  if (!list.length) { el('patientsList').innerHTML = '<p class="empty">لا توجد حالات مطابقة للبحث.</p>'; return; }
  el('patientsList').innerHTML = list.map(function (p) {
    var bs = blockStatus(p.points);
    var blocked = p.status.indexOf('محظور') === 0;
    return '<div class="patient"><h3>' + esc(p.name) + ' ' +
      '<span class="badge ' + bs.cls + '">' + bs.label + '</span></h3>' +
      '<p>🩺 التشخيص: <strong>' + esc(p.diag) + '</strong> · 📍 ' + esc(p.area) + ' — ' + esc(p.district) + '</p>' +
      '<p>⭐ درجة الالتزام: <strong>' + p.points + ' نقطة مخالفة · ' + p.commitment + '%</strong> · 🕐 ' + esc(p.times) + '</p>' +
      '<p>📞 رقم التليفون مخفي — يظهر بعد تأكيد الطرفين.</p>' +
      (blocked
        ? '<p class="hint">هذه الحالة محظورة حالياً (' + esc(p.status) + ') ولا يمكن حجزها.</p>'
        : '<button class="btn btn-primary btn-small" data-book="' + p.id + '">📅 احجز هذه الحالة</button>') +
      '</div>';
  }).join('');
  el('patientsList').querySelectorAll('[data-book]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = bookPatient(state, b.dataset.book);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderHome(); renderAgreements(); renderChatSelect();
      alert('✅ تم إنشاء طلب الحجز مع ' + r.agreement.patientName + ' — روح لتبويب "اتفاقاتي" للتأكيد.');
    });
  });
}

function stageHtml(ag) {
  return '<div class="stages">' + STAGES.map(function (s, i) {
    var cls = i < ag.stageIndex ? 'done' : (i === ag.stageIndex ? 'now' : '');
    return '<span class="stage ' + cls + '">' + s + '</span>';
  }).join('') + '</div>';
}

function renderAgreements() {
  var list = state.agreements;
  el('noAgreements').style.display = list.length ? 'none' : 'block';
  el('agreementsList').innerHTML = list.map(function (ag) {
    var p = findPatient(state, ag.patientId);
    return '<div class="patient"><h3>' + esc(ag.patientName) + ' — ' + esc(ag.diag) + '</h3>' +
      '<p>📅 الامتحان: ' + esc(ag.examDate) + ' · أُنشئ: ' + esc(ag.created) + '</p>' +
      stageHtml(ag) +
      (ag.stageIndex < 1 ? '<button class="btn btn-primary btn-small" data-confirm="' + ag.id + '">✅ تأكيد الاتفاق</button>' : '') +
      (ag.stageIndex >= 1 && ag.stageIndex < 3 ? '<button class="btn btn-primary btn-small" data-attend="' + ag.id + '">✅ تأكيد حضور الحالة</button>' : '') +
      (ag.stageIndex >= 3 ? '<span class="badge badge-ok">✅ حضرت</span> ' : '') +
      (ag.rating ? '<span class="badge badge-ok">⭐ تقييمك: ' + ag.rating + '/5</span>' : (ag.stageIndex >= 3 ? '<button class="btn btn-small" data-rate="' + ag.id + '">⭐ قيّم التجربة (5)</button>' : '')) +
      '<button class="btn btn-small" data-chat="' + ag.id + '">💬 افتح الشات</button>' +
      '</div>';
  }).join('');
  el('agreementsList').querySelectorAll('[data-confirm]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = confirmAgreement(state, b.dataset.confirm);
      if (r.ok) { saveState(state); renderAgreements(); renderHome(); renderChatSelect(); alert('✅ تم تأكيد الاتفاق — التواصل الآن من الشات الداخلي.'); }
    });
  });
  el('agreementsList').querySelectorAll('[data-attend]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = confirmAttendance(state, b.dataset.attend);
      if (r.ok) { saveState(state); renderAgreements(); renderHome(); alert('✅ تم تأكيد حضور الحالة. شكراً!'); }
    });
  });
  el('agreementsList').querySelectorAll('[data-rate]').forEach(function (b) {
    b.addEventListener('click', function () {
      rateAgreement(state, b.dataset.rate, 5); saveState(state); renderAgreements();
    });
  });
  el('agreementsList').querySelectorAll('[data-chat]').forEach(function (b) {
    b.addEventListener('click', function () { showTab('chat'); el('chatAgreement').value = b.dataset.chat; renderChat(); });
  });
  // قائمة البلاغات
  el('reportPatient').innerHTML = state.patients.map(function (p) {
    return '<option value="' + p.id + '">' + esc(p.name) + ' — ' + esc(p.diag) + ' (' + p.points + ' نقطة)</option>';
  }).join('');
  el('reportsList').innerHTML = state.reports.map(function (r) {
    return '<div class="report"><strong>' + esc(r.patientName) + '</strong> — ' + esc(r.label) +
      ' (+' + r.points + ' نقطة، الإجمالي ' + r.totalPoints + ') — الإجراء: <strong>' + esc(r.action) + '</strong><br>' +
      (r.details ? 'تفاصيل: ' + esc(r.details) + '<br>' : '') +
      (r.response ? '💬 رد الحالة: ' + esc(r.response) : '<em>الحالة لم ترد بعد — لها حق الرد وتوضيح ظرفها.</em>') +
      '</div>';
  }).join('');
}

function renderChatSelect() {
  el('chatAgreement').innerHTML = state.agreements.length
    ? state.agreements.map(function (a) { return '<option value="' + a.id + '">' + esc(a.patientName) + ' — ' + esc(a.examDate) + '</option>'; }).join('')
    : '<option value="">لا توجد اتفاقات بعد</option>';
}

function renderChat() {
  renderChatSelect();
  var id = el('chatAgreement').value;
  var box = el('chatBox');
  if (!id || !state.chats[id]) {
    box.innerHTML = '<p class="empty">لا يوجد شات بعد — احجز حالة من تبويب الحالات أولاً.</p>';
    el('phoneHint').textContent = '📞 رقم التليفون مخفي — يظهر بعد تأكيد الطرفين.';
    return;
  }
  var ag = state.agreements.find(function (a) { return a.id === id; });
  box.innerHTML = state.chats[id].map(function (m) {
    var cls = m.from === 'doctor' ? 'me' : (m.from === 'system' ? '' : 'them');
    if (m.from === 'system') return '<p class="hint" style="text-align:center">' + esc(m.text) + '</p>';
    return '<div class="bubble ' + cls + '">' + esc(m.text) + '</div>';
  }).join('');
  box.scrollTop = box.scrollHeight;
  el('phoneHint').textContent = ag && ag.stageIndex >= 1
    ? '📞 تم تأكيد الطرفين — رقم التليفون: 01•• ••• ••42 (يظهر كاملاً بعد التأكيد)'
    : '📞 رقم التليفون مخفي — يظهر بعد تأكيد الطرفين.';
}

function init() {
  state = loadState();
  saveState(state);
  renderHome();
  renderPatients();
  renderAgreements();
  renderChatSelect();

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { showTab(t.dataset.tab); });
  });
  ['searchInput', 'filterDiag', 'filterArea', 'filterCommit'].forEach(function (id) {
    el(id).addEventListener('input', renderPatients);
    el(id).addEventListener('change', renderPatients);
  });
  el('saveExamBtn').addEventListener('click', function () {
    state.examDate = el('examDateInput').value || state.examDate;
    state.specialty = el('specialtyInput').value;
    state.neededDiag = el('neededInput').value;
    state.casesNeeded = parseInt(el('casesNeededInput').value || '1', 10);
    saveState(state); renderHome();
    el('examMsg').textContent = '✅ تم حفظ بيانات الامتحان.';
  });
  el('reportBtn').addEventListener('click', function () {
    var r = reportViolation(state, el('reportPatient').value, el('reportType').value, el('reportDetails').value);
    if (!r.ok) { el('reportMsg').textContent = r.error; return; }
    saveState(state); renderAgreements(); renderPatients(); renderHome();
    el('reportMsg').textContent = '✅ تم تسجيل البلاغ: +' + r.report.points + ' نقطة — الإجراء الحالي للحالة: ' + r.block.level + '. للحالة حق الرد وتوضيح ظرفها.';
    el('reportDetails').value = '';
  });
  el('chatSendBtn').addEventListener('click', function () { sendChat(); });
  el('chatText').addEventListener('keydown', function (e) { if (e.key === 'Enter') sendChat(); });
  el('chatAgreement').addEventListener('change', renderChat);
  document.querySelectorAll('.chip').forEach(function (c) {
    c.addEventListener('click', function () {
      var t = c.dataset.quick.replace('{date}', state.examDate);
      el('chatText').value = t;
      sendChat();
    });
  });
  el('volBtn').addEventListener('click', function () {
    var r = registerVolunteer(state, {
      name: el('volName').value,
      diag: el('volDiag').value,
      area: el('volArea').value,
      times: el('volTimes').value,
      consent: el('volConsent').checked
    });
    if (!r.ok) { el('volMsg').textContent = '⚠️ ' + r.error; return; }
    saveState(state); renderPatients(); renderHome();
    el('volMsg').textContent = '✅ تم تسجيلك كمتطوع بنجاح — شكراً لمساعدتك دكاترة الامتياز!';
    el('volName').value = ''; el('volTimes').value = ''; el('volConsent').checked = false;
  });
  el('resetBtn').addEventListener('click', function () {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    state = createState(); saveState(state);
    renderHome(); renderPatients(); renderAgreements(); renderChatSelect();
    alert('تمت إعادة تعيين بيانات النسخة التجريبية.');
  });

  function sendChat() {
    var id = el('chatAgreement').value;
    var r = sendChatMessage(state, id, el('chatText').value, 'doctor');
    if (!r.ok) { alert(r.error); return; }
    el('chatText').value = '';
    saveState(state); renderChat();
    setTimeout(function () {
      patientAutoReply(state, id);
      saveState(state); renderChat();
    }, 900);
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createState: createState,
    loadState: loadState,
    saveState: saveState,
    blockStatus: blockStatus,
    applyPointsToPatient: applyPointsToPatient,
    daysUntilExam: daysUntilExam,
    remindersFor: remindersFor,
    filterPatients: filterPatients,
    findPatient: findPatient,
    bookPatient: bookPatient,
    confirmAgreement: confirmAgreement,
    confirmAttendance: confirmAttendance,
    rateAgreement: rateAgreement,
    sendChatMessage: sendChatMessage,
    patientAutoReply: patientAutoReply,
    reportViolation: reportViolation,
    respondToReport: respondToReport,
    registerVolunteer: registerVolunteer,
    VIOLATIONS: VIOLATIONS,
    STAGES: STAGES,
    STORAGE_KEY: STORAGE_KEY
  };
}
