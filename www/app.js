/* دكاترة الامتياز — MVP بدون سيرفر، كل البيانات في localStorage
   الإصدار 2: بلاغات بمراجعة، بلوك متدرج حسب المخالفات المؤكدة مع انتهاء
   تلقائي، إلغاء/إعادة حجز، توثيق دكتور، لوحة إدارة، مطابقة مقترحة.
   الإصدار 2.1: ربط Firebase (Auth + Firestore) — localStorage يبقى
   مخزناً محلياً/أوفلاين، والمزامنة لـ Firestore بتحصل لما المستخدم
   مسجّل دخول وأونلاين. من غير تسجيل دخول، البيانات التجريبية بتفضل
   محلية زي ما هي. */
'use strict';

var STORAGE_KEY = 'imtiaz_doctors_v2';
var SCHEMA_VERSION = 2;

var VIOLATIONS = {
  refused_after_confirm: { points: 3, label: 'رفض بعد التأكيد النهائي' },
  no_show: { points: 3, label: 'عدم حضور بعد التأكيد' },
  late_cancel: { points: 2, label: 'إلغاء متأخر (قبل الامتحان بأقل من 24 ساعة)' },
  rude: { points: 2, label: 'إساءة في التعامل' },
  late_over_hour: { points: 1, label: 'تأخير أكثر من ساعة' }
};

var DOCTOR_VIOLATIONS = {
  doctor_cancel: { points: 3, label: 'إلغاء الدكتور للاتفاق من غير سبب' },
  doctor_no_show: { points: 3, label: 'عدم حضور الدكتور يوم الامتحان' },
  doctor_rude: { points: 2, label: 'إساءة الدكتور في التعامل' }
};

var STAGES = ['طلب', 'تأكيد', 'تذكير', 'حضور', 'مكتمل'];
var FINAL_STAGES = ['ملغي', 'مكتمل'];

/* ---------- Firebase: الإعدادات والجسر ----------
   الجسر الحقيقي في www/firebase.js (ES module بيحمّل الـ SDK من الـ CDN
   وينشئ window.ImtiazFirebase). كل الكود هنا بيكلم الجسر بس، فلو الـ SDK
   متحملش (أوفلاين) كل حاجة بتفضل محلية من غير ما التطبيق يقع.
   firebaseConfig من ~/workspace/apps/imtiaz-doctors.firebase-config.json
   (مشروع imtiaz-doctors). */
var FIREBASE_CONFIG = {
  apiKey: 'AIzaSyA4k4BzfeWX6tA6PnkWJACZ0idkLVZOVVg',
  authDomain: 'imtiaz-doctors.firebaseapp.com',
  projectId: 'imtiaz-doctors',
  storageBucket: 'imtiaz-doctors.firebasestorage.app',
  messagingSenderId: '1019558729391',
  appId: '1:1019558729391:web:7c33d8607b22d9de98665a'
};
var SYNC_DEBOUNCE_MS = 800;

/* حالة المصادقة والمزامنة (ذاكرة فقط — مش بتتخزن غير authUid/authRole). */
var authUser = null;        /* { uid, email } أو null */
var authRole = 'doctor';    /* doctor | patient */
var fbReady = false;        /* الجسر اتحمّل وبقى متاح */
var fbUnsubs = [];          /* إلغاء اشتراكات onSnapshot عند الخروج */
var fbSyncTimer = null;
var fbSyncStatus = 'local'; /* local | syncing | synced | error */
var fbLoadedOnce = false;   /* اتحمّلت بيانات السحابة مرة بعد الدخول */

function fb() {
  try {
    if (typeof window !== 'undefined' && window.ImtiazFirebase && window.ImtiazFirebase.available) return window.ImtiazFirebase;
  } catch (e) {}
  return null;
}

function firebaseAuthErrorMessage(code) {
  var map = {
    'auth/email-already-in-use': 'الإيميل ده مسجّل بالفعل — جرّب تسجيل الدخول.',
    'auth/invalid-email': 'صيغة الإيميل غير صحيحة.',
    'auth/weak-password': 'كلمة السر ضعيفة — لازم 6 أحرف على الأقل.',
    'auth/user-not-found': 'مفيش حساب بالإيميل ده — أنشئ حساباً جديداً.',
    'auth/wrong-password': 'كلمة السر غير صحيحة.',
    'auth/invalid-credential': 'بيانات الدخول غير صحيحة — اتأكد من الإيميل وكلمة السر.',
    'auth/too-many-requests': 'محاولات كثيرة — استنى شوية وحاول تاني.',
    'auth/network-request-failed': 'مفيش اتصال بالإنترنت — اتأكد من الشبكة وحاول تاني.',
    'auth/operation-not-allowed': 'تسجيل الدخول بالإيميل غير مفعّل في المشروع.'
  };
  return map[code] || ('خطأ في المصادقة' + (code ? ' (' + code + ')' : ''));
}

/* هاش صغير ثابت — معرّف deterministic لرسالة الشات عشان إعادة
   المزامنة متكرّرش نفس الرسالة في Firestore. */
function simpleHash(s) {
  var h = 0;
  for (var i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
  return (h < 0 ? -h : h).toString(36);
}

function msgDocId(agreementId, index, msg) {
  return agreementId + '_' + index + '_' + simpleHash((msg.from || '') + '|' + (msg.text || ''));
}

/* Firestore بيرجع Timestamps؛ نحوّلها لنص ISO زي باقي الحالة المحلية. */
function normalizeRemoteValue(v) {
  if (v && typeof v === 'object' && typeof v.toDate === 'function') {
    try { return v.toDate().toISOString(); } catch (e) { return v; }
  }
  return v;
}

function normalizeRemoteDoc(d) {
  var out = {};
  Object.keys(d || {}).forEach(function (k) { out[k] = normalizeRemoteValue(d[k]); });
  return out;
}

/* ---------- تحويل الحالة المحلية لمستندات Firestore (دوال نقية) ----------
   القاعدة: رقم التليفون لا يتزامن أبداً في مجموعة patients العامة
   (المجموعة مقروءة لأي مستخدم مسجّل). الرقم بيروح بس في مستند الاتفاق
   (مقروء لطرفي الاتفاق بس حسب firestore.rules)، وبيظهر في الواجهة
   بعد تأكيد الطرفين زي ما كان. */
function doctorDocForFirestore(st, uid) {
  var d = st.doctor || {};
  return {
    uid: uid, name: d.name || '', university: d.university || '', hospital: d.hospital || '',
    area: d.area || '', specialty: d.specialty || '', verified: !!d.verified,
    points: d.points || 0, offences: d.offences || 0, status: d.status || '',
    examDate: st.examDate || '', examArea: st.examArea || '',
    neededDiag: st.neededDiag || '', casesNeeded: st.casesNeeded || 1
  };
}

function patientProfileDocForFirestore(profile) {
  return {
    uid: profile.uid, name: profile.name || '', email: profile.email || '',
    diag: profile.diag || '', area: profile.area || '', district: profile.district || '',
    times: profile.times || '', baseCommitment: 80, commitment: 80,
    points: 0, offences: 0, status: 'متاح', block: null, suspended: false
  };
}

/* مستند مريض عام — من غير رقم التليفون. بيتزامن بس المتطوعين اللي
   اتسجلوا من الجهاز ده وهم مسجّلين دخول (ownerUid موجود). حالات البذرة
   التجريبية (p1..p8) بتفضل محلية ومبتتزامنش. */
function patientDocForFirestore(p) {
  return {
    id: p.id, ownerUid: p.ownerUid || null, name: p.name, diag: p.diag, area: p.area,
    district: p.district, times: p.times, baseCommitment: p.baseCommitment,
    commitment: p.commitment, points: p.points || 0, offences: p.offences || 0,
    status: p.status || 'متاح', block: p.block || null,
    lastBlockOffences: p.lastBlockOffences || 0, suspended: !!p.suspended
  };
}

function agreementDocForFirestore(st, ag) {
  var p = findPatient(st, ag.patientId);
  return {
    id: ag.id, doctorUid: ag.doctorUid || null, patientUid: ag.patientUid || null,
    patientId: ag.patientId, patientName: ag.patientName, diag: ag.diag,
    examDate: ag.examDate, stage: ag.stage, stageIndex: ag.stageIndex,
    created: ag.created, rating: ag.rating, ratingComment: ag.ratingComment || '',
    doctorRating: ag.doctorRating, doctorRatingComment: ag.doctorRatingComment || '',
    patientConfirmed: !!ag.patientConfirmed, meetingPlace: ag.meetingPlace || '',
    meetingTime: ag.meetingTime || '', reminders: ag.reminders || [],
    patientPhone: (p && p.phone) || ''
  };
}

function messageDocForFirestore(agreementId, msg) {
  return { agreementId: agreementId, from: msg.from || 'doctor', text: msg.text || '' };
}

function reportDocForFirestore(st, rep) {
  var p = findPatient(st, rep.patientId);
  return {
    id: rep.id, reporterUid: rep.reporterUid || st.authUid || null,
    patientId: rep.patientId, patientName: rep.patientName,
    patientUid: (p && p.ownerUid) || null,
    agreementId: rep.agreementId, type: rep.type, label: rep.label,
    points: rep.points, totalPoints: rep.totalPoints || 0, action: rep.action || '',
    details: rep.details || '', response: rep.response || '',
    status: rep.status || 'pending', date: rep.date || todayISO()
  };
}

function ratingDocForFirestore(st, ag, by) {
  var isDoctor = by === 'doctor';
  return {
    id: ag.id + '_' + by, agreementId: ag.id,
    doctorUid: ag.doctorUid || st.authUid || null,
    patientId: ag.patientId, patientName: ag.patientName,
    raterUid: st.authUid || null, by: by,
    stars: isDoctor ? ag.rating : ag.doctorRating,
    comment: isDoctor ? (ag.ratingComment || '') : (ag.doctorRatingComment || ''),
    date: todayISO()
  };
}

/* ---------- دمج بيانات السحابة في الحالة المحلية (دوال نقية) ---------- */
function mergeRemoteDoctor(st, doc) {
  if (!doc) return st;
  var d = st.doctor;
  ['name', 'university', 'hospital', 'area', 'specialty', 'status'].forEach(function (k) {
    if (typeof doc[k] === 'string' && doc[k]) d[k] = doc[k];
  });
  if (typeof doc.verified === 'boolean') d.verified = doc.verified;
  if (typeof doc.points === 'number') d.points = doc.points;
  if (typeof doc.offences === 'number') d.offences = doc.offences;
  ['examDate', 'examArea', 'neededDiag'].forEach(function (k) {
    if (typeof doc[k] === 'string' && doc[k]) st[k] = doc[k];
  });
  if (typeof doc.casesNeeded === 'number') st.casesNeeded = clamp(Math.round(doc.casesNeeded) || 1, 1, 5);
  refreshDoctorBlock(st);
  return st;
}

function mergeRemotePatientProfile(st, doc) {
  if (!doc) return st;
  st.patientProfile = {
    uid: doc.uid || st.authUid || '', name: doc.name || '', email: doc.email || '',
    diag: doc.diag || '', area: doc.area || '', district: doc.district || '',
    times: doc.times || ''
  };
  return st;
}

function mergeRemotePatient(st, doc) {
  if (!doc || !doc.id) return st;
  var existing = findPatient(st, doc.id);
  if (existing) {
    ['name', 'diag', 'area', 'district', 'times', 'status'].forEach(function (k) {
      if (typeof doc[k] === 'string' && doc[k]) existing[k] = doc[k];
    });
    /* commitment مشتق من baseCommitment والنقاط — لا يُنسخ مباشرةً من
       السحابة؛ يُعاد حسابه في refreshPatientBlock. */
    if (typeof doc.baseCommitment === 'number') existing.baseCommitment = doc.baseCommitment;
    if (typeof doc.points === 'number') existing.points = doc.points;
    if (typeof doc.offences === 'number') existing.offences = doc.offences;
    if (typeof doc.baseCommitment === 'number') existing.baseCommitment = doc.baseCommitment;
    if (doc.block !== undefined) existing.block = doc.block;
    if (typeof doc.suspended === 'boolean') existing.suspended = doc.suspended;
    refreshPatientBlock(st, existing);
  } else {
    var p = {
      id: doc.id, name: doc.name || 'مريض', diag: doc.diag || 'باطنة',
      area: doc.area || 'القاهرة', district: doc.district || doc.area || 'القاهرة',
      phone: '', baseCommitment: doc.baseCommitment || 80,
      commitment: doc.commitment || 80, points: doc.points || 0,
      offences: doc.offences || 0, times: doc.times || 'حسب الاتفاق',
      status: 'متاح', block: doc.block || null,
      lastBlockOffences: doc.lastBlockOffences || 0, suspended: !!doc.suspended
    };
    if (doc.ownerUid) p.ownerUid = doc.ownerUid;
    p.commitment = commitmentOf(p);
    st.patients.push(p);
    refreshPatientBlock(st, p);
  }
  return st;
}

function mergeRemoteAgreement(st, doc) {
  if (!doc || !doc.id) return st;
  var ag = st.agreements.find(function (a) { return a.id === doc.id; });
  if (!ag) {
    ag = {
      id: doc.id, patientId: doc.patientId, patientName: doc.patientName || '',
      diag: doc.diag || '', examDate: doc.examDate || st.examDate,
      stage: doc.stage || 'طلب', stageIndex: typeof doc.stageIndex === 'number' ? doc.stageIndex : 0,
      created: doc.created || todayISO(), rating: doc.rating || null,
      ratingComment: doc.ratingComment || '', doctorRating: doc.doctorRating || null,
      doctorRatingComment: doc.doctorRatingComment || '', patientConfirmed: !!doc.patientConfirmed,
      meetingPlace: doc.meetingPlace || '', meetingTime: doc.meetingTime || '10:00 صباحاً',
      reminders: Array.isArray(doc.reminders) ? doc.reminders : null
    };
    if (!ag.reminders) ag.reminders = buildReminders(ag);
    st.agreements.push(ag);
  } else {
    ['patientName', 'diag', 'examDate', 'stage', 'meetingPlace', 'meetingTime', 'ratingComment', 'doctorRatingComment'].forEach(function (k) {
      if (doc[k] !== undefined && doc[k] !== null) ag[k] = doc[k];
    });
    if (typeof doc.stageIndex === 'number') { ag.stage = doc.stage || ag.stage; ag.stageIndex = doc.stageIndex; }
    if (doc.rating !== undefined) ag.rating = doc.rating;
    if (doc.doctorRating !== undefined) ag.doctorRating = doc.doctorRating;
    if (typeof doc.patientConfirmed === 'boolean') ag.patientConfirmed = doc.patientConfirmed;
    if (Array.isArray(doc.reminders) && doc.reminders.length) ag.reminders = doc.reminders;
  }
  if (doc.doctorUid) ag.doctorUid = doc.doctorUid;
  if (doc.patientUid) ag.patientUid = doc.patientUid;
  /* رقم التليفون بييجي من مستند الاتفاق (للطرفين بس) — مش من patients. */
  if (doc.patientPhone) {
    var p = findPatient(st, ag.patientId);
    if (p && !p.phone) p.phone = doc.patientPhone;
  }
  return st;
}

function mergeRemoteMessages(st, agreementId, msgs) {
  if (!Array.isArray(msgs)) return st;
  var sorted = msgs.slice().sort(function (a, b) {
    var ai = parseInt(String(a.id || '').split('_')[1] || '0', 10);
    var bi = parseInt(String(b.id || '').split('_')[1] || '0', 10);
    return ai - bi;
  });
  st.chats[agreementId] = sorted.map(function (m) {
    return { from: m.from || 'doctor', text: m.text || '' };
  });
  return st;
}

function mergeRemoteReport(st, doc) {
  if (!doc || !doc.id) return st;
  var rep = st.reports.find(function (r) { return r.id === doc.id; });
  if (!rep) {
    st.reports.push({
      id: doc.id, patientId: doc.patientId || '', patientName: doc.patientName || '',
      agreementId: doc.agreementId || '', type: doc.type || '', label: doc.label || '',
      points: doc.points || 0, totalPoints: doc.totalPoints || 0,
      action: doc.action || '', details: doc.details || '', response: doc.response || '',
      status: doc.status || 'pending', date: doc.date || todayISO()
    });
  } else {
    if (doc.status) rep.status = doc.status;
    if (doc.action) rep.action = doc.action;
    if (doc.response !== undefined) rep.response = doc.response;
    if (typeof doc.totalPoints === 'number') rep.totalPoints = doc.totalPoints;
  }
  return st;
}

function isSeedPatientId(id) {
  return /^p[1-8]$/.test(String(id || ''));
}

/* ---------- المزامنة والاشتراكات اللحظية ---------- */
function scheduleSync() {
  if (!fb() || !authUser) return;
  if (typeof setTimeout === 'undefined') return;
  if (fbSyncTimer) clearTimeout(fbSyncTimer);
  fbSyncTimer = setTimeout(function () { syncAllToFirestore(); }, SYNC_DEBOUNCE_MS);
}

async function syncAllToFirestore() {
  var bridge = fb();
  if (!bridge || !authUser || !state) return { ok: false, error: 'not signed in' };
  fbSyncStatus = 'syncing';
  renderSyncStatus();
  try {
    if (authRole === 'doctor') {
      await bridge.saveDoc('doctors', authUser.uid, doctorDocForFirestore(state, authUser.uid));
    } else if (state.patientProfile) {
      await bridge.saveDoc('patients', authUser.uid, patientProfileDocForFirestore(state.patientProfile));
    }
    var i, ag, msgs;
    for (i = 0; i < state.agreements.length; i++) {
      ag = state.agreements[i];
      if (ag.doctorUid !== authUser.uid && ag.patientUid !== authUser.uid) continue;
      await bridge.saveDoc('agreements', ag.id, agreementDocForFirestore(state, ag));
      msgs = state.chats[ag.id] || [];
      for (var j = 0; j < msgs.length; j++) {
        await bridge.saveDoc('messages', msgDocId(ag.id, j, msgs[j]), messageDocForFirestore(ag.id, msgs[j]));
      }
      if (ag.rating) await bridge.saveDoc('ratings', ag.id + '_doctor', ratingDocForFirestore(state, ag, 'doctor'));
      if (ag.doctorRating) await bridge.saveDoc('ratings', ag.id + '_patient', ratingDocForFirestore(state, ag, 'patient'));
    }
    for (i = 0; i < state.patients.length; i++) {
      var p = state.patients[i];
      if (p.ownerUid === authUser.uid && !isSeedPatientId(p.id)) {
        await bridge.saveDoc('patients', p.id, patientDocForFirestore(p));
      }
    }
    for (i = 0; i < state.reports.length; i++) {
      var rep = state.reports[i];
      if (rep.reporterUid === authUser.uid || !rep.reporterUid) {
        await bridge.saveDoc('reports', rep.id, reportDocForFirestore(state, rep));
      }
    }
    fbSyncStatus = 'synced';
  } catch (e) {
    fbSyncStatus = 'error';
  }
  renderSyncStatus();
  return { ok: fbSyncStatus === 'synced' };
}

function stopFirestoreSubscriptions() {
  fbUnsubs.forEach(function (u) { try { u(); } catch (e) {} });
  fbUnsubs = [];
}

function subscribeFirestore() {
  var bridge = fb();
  if (!bridge || !authUser || !state) return;
  stopFirestoreSubscriptions();
  var uid = authUser.uid;
  var field = authRole === 'doctor' ? 'doctorUid' : 'patientUid';
  try {
    fbUnsubs.push(bridge.subscribe('agreements', field, '==', uid, function (docs, err) {
      if (err || !docs) return;
      docs.forEach(function (d) { mergeRemoteAgreement(state, normalizeRemoteDoc(d)); });
      saveState(state);
      renderHome(); renderAgreements(); renderChatSelect();
    }));
    fbUnsubs.push(bridge.subscribe('reports', 'reporterUid', '==', uid, function (docs, err) {
      if (err || !docs) return;
      docs.forEach(function (d) { mergeRemoteReport(state, normalizeRemoteDoc(d)); });
      saveState(state);
      renderAgreements(); renderAdmin();
    }));
    if (state.agreements.length) {
      var ids = state.agreements.map(function (a) { return a.id; }).slice(0, 30);
      fbUnsubs.push(bridge.subscribe('messages', 'agreementId', 'in', ids, function (docs, err) {
        if (err || !docs) return;
        var byAg = {};
        docs.forEach(function (d) {
          var dd = normalizeRemoteDoc(d);
          if (!byAg[dd.agreementId]) byAg[dd.agreementId] = [];
          byAg[dd.agreementId].push(dd);
        });
        Object.keys(byAg).forEach(function (agId) { mergeRemoteMessages(state, agId, byAg[agId]); });
        saveState(state);
        renderChat();
      }));
    }
  } catch (e) { /* الاشتراك فشل — التطبيق بيكمل محلي */ }
}

/* تحميل بيانات السحابة مرة واحدة بعد الدخول ودمجها في الحالة المحلية. */
async function loadRemoteData() {
  var bridge = fb();
  if (!bridge || !authUser || !state) return { ok: false, error: 'not signed in' };
  var uid = authUser.uid;
  try {
    if (authRole === 'doctor') {
      var docRes = await bridge.getDocOnce('doctors', uid);
      if (docRes && docRes.exists) mergeRemoteDoctor(state, normalizeRemoteDoc(docRes.data));
    } else {
      var patRes = await bridge.getDocOnce('patients', uid);
      if (patRes && patRes.exists) mergeRemotePatientProfile(state, normalizeRemoteDoc(patRes.data));
    }
    var field = authRole === 'doctor' ? 'doctorUid' : 'patientUid';
    var agRes = await bridge.queryDocs('agreements', field, '==', uid);
    if (agRes && agRes.ok) {
      agRes.docs.forEach(function (d) { mergeRemoteAgreement(state, normalizeRemoteDoc(d)); });
      var ids = state.agreements.map(function (a) { return a.id; }).slice(0, 30);
      if (ids.length) {
        var msgRes = await bridge.queryDocs('messages', 'agreementId', 'in', ids);
        if (msgRes && msgRes.ok) {
          var byAg = {};
          msgRes.docs.forEach(function (d) {
            var dd = normalizeRemoteDoc(d);
            if (!byAg[dd.agreementId]) byAg[dd.agreementId] = [];
            byAg[dd.agreementId].push(dd);
          });
          Object.keys(byAg).forEach(function (agId) { mergeRemoteMessages(state, agId, byAg[agId]); });
        }
      }
    }
    var repRes = await bridge.queryDocs('reports', 'reporterUid', '==', uid);
    if (repRes && repRes.ok) repRes.docs.forEach(function (d) { mergeRemoteReport(state, normalizeRemoteDoc(d)); });
    fbLoadedOnce = true;
    saveState(state);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ---------- المصادقة ---------- */
function handleAuthUser(user, role) {
  authUser = user || null;
  if (user) {
    authRole = role || state.authRole || 'doctor';
    state.authUid = user.uid;
    state.authRole = authRole;
    /* اتفاقات وبلاغات اتعملت محلياً قبل الدخول بتتنسب للحساب ده. */
    state.agreements.forEach(function (ag) {
      if (authRole === 'doctor' && !ag.doctorUid) ag.doctorUid = user.uid;
      if (authRole === 'patient' && !ag.patientUid) ag.patientUid = user.uid;
    });
    state.reports.forEach(function (rep) { if (!rep.reporterUid) rep.reporterUid = user.uid; });
    if (authRole === 'patient' && !state.patientProfile) {
      state.patientProfile = { uid: user.uid, name: '', email: user.email || '', diag: '', area: '', district: '', times: '' };
    }
    saveState(state);
    loadRemoteData().then(function () {
      subscribeFirestore();
      renderAuth(); renderHome(); renderPatients(); renderAgreements(); renderChatSelect(); renderProfile(); renderAdmin();
    });
  } else {
    stopFirestoreSubscriptions();
    fbLoadedOnce = false;
    fbSyncStatus = 'local';
    if (state) { state.authUid = null; saveState(state); }
    renderAuth();
  }
}

async function signUpWithFirebase(email, password, name, role) {
  var bridge = fb();
  if (!bridge) return { ok: false, error: 'Firebase غير متاح حالياً — اتأكد من الاتصال بالإنترنت وأعد تحميل التطبيق.' };
  email = (email || '').trim();
  if (!email || email.indexOf('@') === -1) return { ok: false, error: 'اكتب بريداً إلكترونياً صحيحاً.' };
  if (!password || password.length < 6) return { ok: false, error: 'كلمة السر لازم تكون 6 أحرف على الأقل.' };
  var r = await bridge.signUp(email, password);
  if (!r.ok) return { ok: false, error: firebaseAuthErrorMessage(r.code) };
  if (role === 'doctor' && state) {
    if (name) state.doctor.name = name;
    state.authRole = 'doctor';
  }
  if (role === 'patient' && state) {
    state.patientProfile = { uid: r.user.uid, name: name || '', email: email, diag: '', area: '', district: '', times: '' };
    state.authRole = 'patient';
  }
  handleAuthUser(r.user, role);
  return { ok: true, user: r.user };
}

async function signInWithFirebase(email, password) {
  var bridge = fb();
  if (!bridge) return { ok: false, error: 'Firebase غير متاح حالياً — اتأكد من الاتصال بالإنترنت وأعد تحميل التطبيق.' };
  email = (email || '').trim();
  if (!email || !password) return { ok: false, error: 'اكتب الإيميل وكلمة السر.' };
  var r = await bridge.signIn(email, password);
  if (!r.ok) return { ok: false, error: firebaseAuthErrorMessage(r.code) };
  handleAuthUser(r.user, state ? state.authRole : 'doctor');
  return { ok: true, user: r.user };
}

async function signOutFirebase() {
  var bridge = fb();
  if (bridge) { try { await bridge.signOut(); } catch (e) {} }
  handleAuthUser(null);
  return { ok: true };
}

function maybeInitFirebase() {
  var bridge = fb();
  if (bridge) {
    fbReady = true;
    try {
      bridge.onAuth(function (user) { handleAuthUser(user); });
    } catch (e) {}
    renderAuth();
  }
}

function todayISO(now) {
  var d = now ? new Date(now) : new Date();
  return d.toISOString().slice(0, 10);
}

function isoDatePlus(days, from) {
  var d = from ? new Date(from + 'T00:00:00') : new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

function maskPhone(phone) {
  phone = String(phone || '');
  if (phone.length < 4) return '•• مخفي ••';
  return '01•• ••• ••' + phone.slice(-2);
}

function validEgyptPhone(phone) {
  return /^01[0-9]{9}$/.test(String(phone || '').replace(/[\s-]/g, ''));
}

/* ---------- الالتزام والبلوك ---------- */
function commitmentOf(p) {
  var base = typeof p.baseCommitment === 'number' ? p.baseCommitment : 80;
  return clamp(base - (p.points || 0) * 10, 40, 100);
}

/* نظام البلوك المتدرج حسب المخالفات *المؤكدة*:
   مخالفة مؤكدة 1 = إنذار رسمي، 2 = بلوك مؤقت 30 يوم، 3+ = بلوك دائم. */
function blockLevelFor(offences) {
  if (offences >= 3) return 'دائم';
  if (offences === 2) return 'مؤقت 30 يوم';
  if (offences === 1) return 'إنذار';
  return 'سليم';
}

/* يحدّث حالة المريض: يفعّل البلوك المؤقت عند المخالفة الثانية، ويرفعه
   تلقائياً بعد انتهاء الـ 30 يوم، ويعرض تاريخ الانتهاء. */
function refreshPatientBlock(state, p, nowStr) {
  var today = nowStr || todayISO();
  p.commitment = commitmentOf(p);
  if (p.suspended) { p.status = 'موقوف من الإدارة'; return p.status; }
  if (!p.block) p.block = null;
  if (p.block && p.block.type === 'temp') {
    if (today > p.block.until) {
      p.block = null;
      p.lastBlockOffences = p.offences;
      p.status = 'متاح';
      return p.status;
    }
    p.status = 'محظور مؤقتاً حتى ' + p.block.until;
    return p.status;
  }
  if (p.offences >= 3) {
    if (!p.block || p.block.type !== 'permanent') p.block = { type: 'permanent', start: today, until: null };
    p.status = 'محظور دائماً';
    return p.status;
  }
  if (p.offences === 2 && p.lastBlockOffences !== 2) {
    p.block = { type: 'temp', start: today, until: isoDatePlus(30, today) };
    p.lastBlockOffences = 2;
    p.status = 'محظور مؤقتاً حتى ' + p.block.until;
    return p.status;
  }
  p.status = 'متاح';
  return p.status;
}

function isPatientBlocked(state, p, nowStr) {
  refreshPatientBlock(state, p, nowStr);
  return p.status.indexOf('محظور') === 0 || p.status.indexOf('موقوف') === 0;
}

function blockStatus(points, offences) {
  /* توافقية: إن اتبعتت نقاط بس، استخدم العتبات القديمة. */
  var o = typeof offences === 'number' ? offences : null;
  if (o !== null) {
    var lvl = blockLevelFor(o);
    if (lvl === 'دائم') return { level: lvl, label: '⛔ بلوك دائم', cls: 'badge-block' };
    if (lvl === 'مؤقت 30 يوم') return { level: lvl, label: '🚫 بلوك مؤقت 30 يوم', cls: 'badge-block' };
    if (lvl === 'إنذار') return { level: lvl, label: '⚠️ إنذار رسمي', cls: 'badge-warn' };
    return { level: lvl, label: '✅ سليم', cls: 'badge-ok' };
  }
  if (points >= 5) return { level: 'دائم', label: '⛔ بلوك دائم', cls: 'badge-block' };
  if (points >= 3) return { level: 'مؤقت 30 يوم', label: '🚫 بلوك مؤقت 30 يوم', cls: 'badge-block' };
  if (points >= 1) return { level: 'إنذار', label: '⚠️ إنذار رسمي', cls: 'badge-warn' };
  return { level: 'سليم', label: '✅ سليم', cls: 'badge-ok' };
}

function applyPointsToPatient(state, patient) {
  patient.commitment = commitmentOf(patient);
  refreshPatientBlock(state, patient);
  return blockStatus(patient.points, patient.offences);
}

/* ---------- بلوك الدكتور ---------- */
function refreshDoctorBlock(state, nowStr) {
  var today = nowStr || todayISO();
  var d = state.doctor;
  if (d.offences >= 3) {
    if (!d.block || d.block.type !== 'permanent') d.block = { type: 'permanent', start: today, until: null };
    d.status = 'محظور دائماً';
    return d.status;
  }
  if (d.block && d.block.type === 'temp') {
    if (today > d.block.until) { d.block = null; d.lastBlockOffences = d.offences; d.status = d.verified ? 'موثّق' : 'غير موثّق'; return d.status; }
    d.status = 'محظور مؤقتاً حتى ' + d.block.until;
    return d.status;
  }
  if (d.offences === 2 && d.lastBlockOffences !== 2) {
    d.block = { type: 'temp', start: today, until: isoDatePlus(30, today) };
    d.lastBlockOffences = 2;
    d.status = 'محظور مؤقتاً حتى ' + d.block.until;
    return d.status;
  }
  d.status = d.verified ? 'موثّق' : 'غير موثّق';
  return d.status;
}

function isDoctorBlocked(state, nowStr) {
  refreshDoctorBlock(state, nowStr);
  return state.doctor.status.indexOf('محظور') === 0;
}

/* ---------- البذرة والحالة ---------- */
function seedPatients() {
  return [
    { id: 'p1', name: 'أ. محمود ع.', diag: 'سكر', area: 'القاهرة', district: 'مدينة نصر', phone: '01011112233', baseCommitment: 95, commitment: 95, points: 0, offences: 0, times: 'السبت والأحد صباحاً', status: 'متاح', block: null, lastBlockOffences: 0, suspended: false },
    { id: 'p2', name: 'أم أحمد', diag: 'ضغط', area: 'الجيزة', district: 'الدقي', phone: '01122223344', baseCommitment: 90, commitment: 90, points: 0, offences: 0, times: 'الأحد والثلاثاء مساءً', status: 'متاح', block: null, lastBlockOffences: 0, suspended: false },
    { id: 'p3', name: 'أ. سيد م.', diag: 'باطنة', area: 'القاهرة', district: 'المعادي', phone: '01233334455', baseCommitment: 88, commitment: 88, points: 0, offences: 0, times: 'الاثنين والأربعاء صباحاً', status: 'متاح', block: null, lastBlockOffences: 0, suspended: false },
    { id: 'p4', name: 'الحاجة فاطمة', diag: 'سكر', area: 'القليوبية', district: 'بنها', phone: '01044445566', baseCommitment: 92, commitment: 92, points: 0, offences: 0, times: 'السبت صباحاً', status: 'متاح', block: null, lastBlockOffences: 0, suspended: false },
    { id: 'p5', name: 'أ. كريم ح.', diag: 'قلب', area: 'الإسكندرية', district: 'سموحة', phone: '01555556677', baseCommitment: 85, commitment: 85, points: 0, offences: 0, times: 'الجمعة والسبت مساءً', status: 'متاح', block: null, lastBlockOffences: 0, suspended: false },
    { id: 'p6', name: 'أ. منى س.', diag: 'ضغط', area: 'القاهرة', district: 'شبرا', phone: '01066667788', baseCommitment: 78, commitment: 78, points: 0, offences: 0, times: 'الأحد صباحاً', status: 'متاح', block: null, lastBlockOffences: 0, suspended: false },
    { id: 'p7', name: 'أ. حسن ع.', diag: 'باطنة', area: 'الجيزة', district: 'فيصل', phone: '01177778899', baseCommitment: 90, commitment: 70, points: 2, offences: 1, times: 'الثلاثاء صباحاً', status: 'متاح', block: null, lastBlockOffences: 0, suspended: false },
    { id: 'p8', name: 'أ. رمضان أ.', diag: 'سكر', area: 'القاهرة', district: 'عين شمس', phone: '01288889900', baseCommitment: 70, commitment: 40, points: 3, offences: 2, times: '—', status: 'محظور مؤقتاً', block: { type: 'temp', start: isoDatePlus(-5), until: isoDatePlus(25) }, lastBlockOffences: 2, suspended: false }
  ];
}

function defaultDoctor() {
  return {
    name: 'د. أحمد محمد', university: 'جامعة القاهرة', hospital: 'مستشفى القصر العيني',
    area: 'القاهرة', specialty: 'باطنة', idProof: '', verified: false,
    points: 0, offences: 0, status: 'غير موثّق', block: null, lastBlockOffences: 0
  };
}

function createState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    authUid: null,          /* Firebase uid بعد تسجيل الدخول — null في الوضع المحلي */
    authRole: 'doctor',     /* doctor | patient */
    patientProfile: null,   /* ملف المريض المسجّل دخول (لو الدور patient) */
    doctor: defaultDoctor(),
    examDate: isoDatePlus(7),
    examArea: 'القاهرة',
    specialty: 'باطنة',
    neededDiag: 'سكر',
    casesNeeded: 1,
    patients: seedPatients(),
    agreements: [],
    chats: {},
    reports: [],
    doctorReports: [],
    seq: 1
  };
}

/* ترحيل آمن: أي حالة قديمة أو ناقصة أو فاسدة تتحول لحالة مكتملة
   بالافتراضات، من غير ما التطبيق يقع عند الفتح. */
function migrateState(s) {
  var st = createState();
  if (!s || typeof s !== 'object') return st;
  if (typeof s.authUid === 'string') st.authUid = s.authUid;
  if (s.authRole === 'doctor' || s.authRole === 'patient') st.authRole = s.authRole;
  if (s.patientProfile && typeof s.patientProfile === 'object') st.patientProfile = s.patientProfile;
  if (s.doctor && typeof s.doctor === 'object') {
    var d = st.doctor;
    ['name', 'university', 'hospital', 'area', 'specialty', 'idProof', 'status'].forEach(function (k) {
      if (typeof s.doctor[k] === 'string' && s.doctor[k]) d[k] = s.doctor[k];
    });
    if (typeof s.doctor.verified === 'boolean') d.verified = s.doctor.verified;
    d.points = typeof s.doctor.points === 'number' ? s.doctor.points : 0;
    d.offences = typeof s.doctor.offences === 'number' ? s.doctor.offences : 0;
    d.block = (s.doctor.block && typeof s.doctor.block === 'object') ? s.doctor.block : null;
    d.lastBlockOffences = typeof s.doctor.lastBlockOffences === 'number' ? s.doctor.lastBlockOffences : 0;
  }
  if (typeof s.examDate === 'string' && s.examDate) st.examDate = s.examDate;
  if (typeof s.examArea === 'string' && s.examArea) st.examArea = s.examArea;
  if (typeof s.specialty === 'string' && s.specialty) st.specialty = s.specialty;
  if (typeof s.neededDiag === 'string' && s.neededDiag) st.neededDiag = s.neededDiag;
  if (typeof s.casesNeeded === 'number') st.casesNeeded = clamp(Math.round(s.casesNeeded) || 1, 1, 5);
  if (typeof s.seq === 'number' && s.seq > 0) st.seq = Math.round(s.seq);
  if (Array.isArray(s.patients) && s.patients.length) {
    st.patients = s.patients.filter(function (p) { return p && typeof p === 'object' && p.id && p.name; }).map(function (p) {
      var base = typeof p.baseCommitment === 'number' ? p.baseCommitment
        : clamp((typeof p.commitment === 'number' ? p.commitment : 80) + (typeof p.points === 'number' ? p.points : 0) * 10, 40, 100);
      var np = {
        id: p.id, name: p.name, diag: p.diag || 'باطنة', area: p.area || 'القاهرة',
        district: p.district || p.area || 'القاهرة', phone: p.phone || '',
        baseCommitment: base, points: typeof p.points === 'number' ? p.points : 0,
        offences: typeof p.offences === 'number' ? p.offences : 0,
        times: p.times || 'حسب الاتفاق', status: 'متاح',
        block: (p.block && typeof p.block === 'object') ? p.block : null,
        lastBlockOffences: typeof p.lastBlockOffences === 'number' ? p.lastBlockOffences : 0,
        suspended: !!p.suspended
      };
      np.commitment = commitmentOf(np);
      return np;
    });
  }
  if (Array.isArray(s.agreements)) {
    st.agreements = s.agreements.filter(function (a) { return a && a.id && a.patientId; }).map(function (a) {
      var ag = {
        id: a.id, patientId: a.patientId, patientName: a.patientName || '',
        diag: a.diag || '', examDate: a.examDate || st.examDate,
        stage: a.stage || 'طلب', stageIndex: typeof a.stageIndex === 'number' ? a.stageIndex : 0,
        created: a.created || todayISO(), rating: typeof a.rating === 'number' ? a.rating : null,
        ratingComment: a.ratingComment || '', doctorRating: typeof a.doctorRating === 'number' ? a.doctorRating : null,
        doctorRatingComment: a.doctorRatingComment || '', patientConfirmed: !!a.patientConfirmed,
        meetingPlace: a.meetingPlace || '', meetingTime: a.meetingTime || '10:00 صباحاً',
        reminders: Array.isArray(a.reminders) ? a.reminders : null,
        doctorUid: typeof a.doctorUid === 'string' ? a.doctorUid : null,
        patientUid: typeof a.patientUid === 'string' ? a.patientUid : null
      };
      if (!ag.reminders) ag.reminders = buildReminders(ag);
      return ag;
    });
  }
  if (s.chats && typeof s.chats === 'object') st.chats = s.chats;
  if (Array.isArray(s.reports)) {
    st.reports = s.reports.filter(function (r) { return r && r.id; }).map(function (r) {
      return {
        id: r.id, patientId: r.patientId || '', patientName: r.patientName || '',
        agreementId: r.agreementId || '', type: r.type || '', label: r.label || '',
        points: typeof r.points === 'number' ? r.points : 0,
        totalPoints: typeof r.totalPoints === 'number' ? r.totalPoints : 0,
        action: r.action || '', details: r.details || '', response: r.response || '',
        status: r.status || 'confirmed', date: r.date || todayISO(),
        reporterUid: typeof r.reporterUid === 'string' ? r.reporterUid : null
      };
    });
  }
  if (Array.isArray(s.doctorReports)) st.doctorReports = s.doctorReports.filter(function (r) { return r && r.id; });
  st.patients.forEach(function (p) { refreshPatientBlock(st, p); });
  refreshDoctorBlock(st);
  return st;
}

function loadState() {
  try {
    if (typeof localStorage !== 'undefined') {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var s = JSON.parse(raw);
        if (s && typeof s === 'object') return migrateState(s);
      }
      var old = localStorage.getItem('imtiaz_doctors_v1');
      if (old) {
        var s1 = JSON.parse(old);
        if (s1 && typeof s1 === 'object') return migrateState(s1);
      }
    }
  } catch (e) { /* تجاهل وابدأ من جديد */ }
  return createState();
}

function saveState(state) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) { /* تجاهل */ }
  /* localStorage هو المخزن المحلي/الأوفلاين؛ المزامنة للسحابة بتحصل
     (debounced) لما المستخدم مسجّل دخول وFirebase متاح. */
  scheduleSync();
}

function exportData(state) {
  return JSON.stringify({ schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(), state: state }, null, 2);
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

/* تذكيرات كل اتفاق على حدة — بتتبعت فعلاً وبتتقدم بالمرحلة. */
function buildReminders(ag) {
  var exam = new Date(ag.examDate + 'T00:00:00');
  function fmt(d) { return d.toISOString().slice(0, 10); }
  var d3 = new Date(exam); d3.setDate(d3.getDate() - 3);
  var d1 = new Date(exam); d1.setDate(d1.getDate() - 1);
  return [
    { key: 'agree', label: 'تأكيد عند الاتفاق', date: ag.created, sent: false, patientConfirmed: false },
    { key: 'd3', label: 'تذكير قبل الامتحان بـ 3 أيام', date: fmt(d3), sent: false, patientConfirmed: false },
    { key: 'd1', label: 'تذكير قبل الامتحان بيوم + تأكيد حضور', date: fmt(d1), sent: false, patientConfirmed: false },
    { key: 'morning', label: 'تذكير صباح يوم الامتحان', date: fmt(exam), sent: false, patientConfirmed: false }
  ];
}

function sendDueReminders(state, agreementId, todayStr) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (FINAL_STAGES.indexOf(ag.stage) !== -1) return { ok: false, error: 'الاتفاق منتهي' };
  var today = todayStr || todayISO();
  var sent = [];
  ag.reminders.forEach(function (r) {
    if (!r.sent && r.date <= today) {
      r.sent = true;
      sent.push(r.label);
      if (!state.chats[ag.id]) state.chats[ag.id] = [];
      state.chats[ag.id].push({ from: 'system', text: '⏰ ' + r.label + ' — ' + r.date });
    }
  });
  if (sent.length && ag.stageIndex < 2) { ag.stage = 'تذكير'; ag.stageIndex = 2; }
  return { ok: true, sent: sent };
}

function patientConfirmAttendance(state, agreementId) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  var d1 = ag.reminders.find(function (r) { return r.key === 'd1'; });
  if (!d1 || !d1.sent) return { ok: false, error: 'لسه تذكير اليوم اللي قبل الامتحان متبعتش' };
  if (ag.patientConfirmed) return { ok: false, error: 'الحالة أكدت حضورها بالفعل' };
  ag.patientConfirmed = true;
  d1.patientConfirmed = true;
  if (!state.chats[ag.id]) state.chats[ag.id] = [];
  state.chats[ag.id].push({ from: 'patient', text: '✅ بأكد حضوري يوم الامتحان إن شاء الله.' });
  return { ok: true, agreement: ag };
}

/* ---------- الحالات والمطابقة ---------- */
function filterPatients(state, q, diag, area, minCommit) {
  q = (q || '').trim();
  return state.patients.filter(function (p) {
    if (q && p.name.indexOf(q) === -1 && (p.area + ' ' + p.district + ' ' + p.diag).indexOf(q) === -1) return false;
    if (diag && p.diag !== diag) return false;
    if (area && p.area !== area) return false;
    if (minCommit && p.commitment < minCommit) return false;
    return true;
  });
}

function findPatient(state, id) {
  return state.patients.find(function (p) { return p.id === id; });
}

/* مطابقة مقترحة: نفس التشخيص المطلوب أولاً، ثم نفس منطقة الامتحان،
   ثم الأعلى التزاماً — مع سبب واضح لكل اقتراح. */
function suggestedMatches(state, limit) {
  var scored = [];
  state.patients.forEach(function (p) {
    if (isPatientBlocked(state, p)) return;
    var active = state.agreements.find(function (a) { return a.patientId === p.id && FINAL_STAGES.indexOf(a.stage) === -1; });
    if (active) return;
    var score = 0;
    var reasons = [];
    if (p.diag === state.neededDiag) { score += 3; reasons.push('نفس التشخيص المطلوب (' + p.diag + ')'); }
    if (p.diag === state.specialty) { score += 1; reasons.push('نفس التخصص'); }
    if (p.area === state.examArea) { score += 2; reasons.push('نفس منطقة الامتحان (' + p.area + ')'); }
    if (p.commitment >= 90) { score += 1; reasons.push('التزام عالي ' + p.commitment + '%'); }
    if (score <= 0) return;
    scored.push({ patient: p, score: score, reason: reasons.join(' · ') });
  });
  scored.sort(function (a, b) { return b.score - a.score || b.patient.commitment - a.patient.commitment; });
  return scored.slice(0, limit || 3);
}

function findReplacement(state, agreementId) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return null;
  var fake = { neededDiag: ag.diag, examArea: state.examArea, specialty: state.specialty, patients: state.patients, agreements: state.agreements };
  var matches = suggestedMatches(fake, 5).filter(function (m) { return m.patient.id !== ag.patientId; });
  return matches.length ? matches[0] : null;
}

/* ---------- حفظ بيانات الامتحان والدكتور ---------- */
function saveExam(state, data, nowStr) {
  var today = nowStr || todayISO();
  var errors = [];
  if (!data || !data.examDate) return { ok: false, error: 'اختار تاريخ الامتحان الأول' };
  if (data.examDate < today) return { ok: false, error: 'تاريخ الامتحان مينفعش يكون في الماضي — اختار تاريخ اليوم أو بعده' };
  var oldDate = state.examDate;
  var cases = clamp(Math.round(parseInt(data.casesNeeded, 10) || 1), 1, 5);
  var clampedNote = (parseInt(data.casesNeeded, 10) || 1) !== cases ? ' (تم ضبط عدد الحالات للحد المسموح 1–5)' : '';
  state.examDate = data.examDate;
  if (data.examArea) state.examArea = data.examArea;
  if (data.specialty) state.specialty = data.specialty;
  if (data.neededDiag) state.neededDiag = data.neededDiag;
  state.casesNeeded = cases;
  if (oldDate !== data.examDate) {
    state.agreements.forEach(function (ag) {
      if (FINAL_STAGES.indexOf(ag.stage) === -1) {
        ag.examDate = data.examDate;
        ag.reminders = buildReminders(ag);
        if (!state.chats[ag.id]) state.chats[ag.id] = [];
        state.chats[ag.id].push({ from: 'system', text: '📅 اتغيّر تاريخ الامتحان إلى ' + data.examDate + ' — تم تحديث التذكيرات.' });
      }
    });
  }
  return { ok: true, note: clampedNote };
}

function saveDoctorProfile(state, data) {
  if (!data || !data.name || !data.name.trim()) return { ok: false, error: 'اكتب اسم الدكتور' };
  if (!data.university || !data.university.trim()) return { ok: false, error: 'اكتب الجامعة' };
  if (!data.hospital || !data.hospital.trim()) return { ok: false, error: 'اكتب المستشفى' };
  var changed = state.doctor.name !== data.name.trim() || state.doctor.idProof !== (data.idProof || '');
  state.doctor.name = data.name.trim();
  state.doctor.university = data.university.trim();
  state.doctor.hospital = data.hospital.trim();
  if (data.area) state.doctor.area = data.area;
  if (data.specialty) { state.doctor.specialty = data.specialty; state.specialty = data.specialty; }
  state.doctor.idProof = data.idProof || state.doctor.idProof;
  if (changed) state.doctor.verified = false;
  refreshDoctorBlock(state);
  return { ok: true, needsVerification: !state.doctor.verified };
}

/* ---------- الحجز والاتفاقات ---------- */
function activeAgreementsCount(state) {
  return state.agreements.filter(function (a) { return FINAL_STAGES.indexOf(a.stage) === -1; }).length;
}

function bookPatient(state, patientId, nowStr) {
  var p = findPatient(state, patientId);
  if (!p) return { ok: false, error: 'الحالة غير موجودة' };
  if (isDoctorBlocked(state, nowStr)) return { ok: false, error: 'حساب الدكتور موقوف حالياً (' + state.doctor.status + ') ولا يمكنه حجز حالات جديدة' };
  if (isPatientBlocked(state, p, nowStr)) return { ok: false, error: 'هذه الحالة محظورة حالياً (' + p.status + ') ولا يمكن حجزها' };
  if (activeAgreementsCount(state) >= state.casesNeeded) return { ok: false, error: 'وصلت للعدد المطلوب من الحالات (' + state.casesNeeded + ') — ألغِ اتفاقاً أو زوّد العدد من بطاقة الامتحان' };
  var existing = state.agreements.find(function (a) { return a.patientId === patientId && FINAL_STAGES.indexOf(a.stage) === -1; });
  if (existing) return { ok: false, error: 'يوجد اتفاق قائم مع هذه الحالة بالفعل' };
  var ag = {
    id: 'ag' + (state.seq++),
    patientId: patientId,
    patientName: p.name,
    diag: p.diag,
    examDate: state.examDate,
    stage: 'طلب',
    stageIndex: 0,
    created: todayISO(nowStr),
    rating: null, ratingComment: '',
    doctorRating: null, doctorRatingComment: '',
    patientConfirmed: false,
    meetingPlace: state.doctor.hospital || 'المستشفى',
    meetingTime: '10:00 صباحاً',
    reminders: null,
    doctorUid: state.authUid || null,
    patientUid: p.ownerUid || null
  };
  ag.reminders = buildReminders(ag);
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

function cancelAgreement(state, agreementId, by) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (FINAL_STAGES.indexOf(ag.stage) !== -1) return { ok: false, error: 'الاتفاق منتهي بالفعل' };
  if (ag.stageIndex > 1) return { ok: false, error: 'مينفعش الإلغاء بعد مرحلة التذكير — تواصل مع الإدارة' };
  var who = by === 'patient' ? 'الحالة' : 'الدكتور';
  ag.stage = 'ملغي';
  ag.stageIndex = -1;
  if (!state.chats[ag.id]) state.chats[ag.id] = [];
  state.chats[ag.id].push({ from: 'system', text: '❌ ألغى ' + who + ' الاتفاق قبل التأكيد النهائي.' });
  var replacement = findReplacement(state, agreementId);
  return { ok: true, agreement: ag, replacement: replacement };
}

function updateAgreementMeeting(state, agreementId, place, time) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (FINAL_STAGES.indexOf(ag.stage) !== -1) return { ok: false, error: 'الاتفاق منتهي' };
  if (place && place.trim()) ag.meetingPlace = place.trim();
  if (time && time.trim()) ag.meetingTime = time.trim();
  return { ok: true, agreement: ag };
}

function confirmAttendance(state, agreementId, todayStr) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (ag.stageIndex < 1) return { ok: false, error: 'لازم تأكيد الاتفاق الأول' };
  var today = todayStr || todayISO();
  if (today < ag.examDate) return { ok: false, error: 'لسه معاد الامتحان مجاش (' + ag.examDate + ') — مينفعش تأكيد الحضور قبل يوم الامتحان' };
  if (ag.stageIndex >= 3) return { ok: false, error: 'الحضور متأكد بالفعل' };
  ag.stage = 'حضور';
  ag.stageIndex = 3;
  state.chats[ag.id].push({ from: 'system', text: '✅ تم تأكيد حضور الحالة يوم الامتحان.' });
  return { ok: true, agreement: ag };
}

function rateAgreement(state, agreementId, stars, comment) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (ag.stageIndex < 3) return { ok: false, error: 'لازم تأكيد الحضور الأول قبل التقييم' };
  stars = clamp(Math.round(parseInt(stars, 10) || 0), 1, 5);
  ag.rating = stars;
  ag.ratingComment = (comment || '').trim();
  ag.stage = 'مكتمل';
  ag.stageIndex = 4;
  return { ok: true, agreement: ag };
}

function patientRateDoctor(state, agreementId, stars, comment) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  if (ag.stageIndex < 3) return { ok: false, error: 'لازم تأكيد الحضور الأول قبل التقييم' };
  stars = clamp(Math.round(parseInt(stars, 10) || 0), 1, 5);
  ag.doctorRating = stars;
  ag.doctorRatingComment = (comment || '').trim();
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

/* ---------- البلاغات: تقديم بمراجعة، مش عقوبة فورية ---------- */
function reportViolation(state, patientId, type, details, agreementId) {
  var p = findPatient(state, patientId);
  if (!p) return { ok: false, error: 'الحالة غير موجودة' };
  var v = VIOLATIONS[type];
  if (!v) return { ok: false, error: 'نوع المخالفة غير صحيح' };
  if (!agreementId) return { ok: false, error: 'البلاغ لازم يكون مرتبط باتفاق حقيقي مع هذه الحالة — اختار الاتفاق' };
  var ag = state.agreements.find(function (a) { return a.id === agreementId && a.patientId === patientId; });
  if (!ag) return { ok: false, error: 'مفيش اتفاق مع هذه الحالة بالاتفاق المختار' };
  if (ag.stageIndex < 1) return { ok: false, error: 'البلاغ بعد التأكيد فقط — الاتفاق لسه في مرحلة الطلب' };
  var dup = state.reports.find(function (r) { return r.agreementId === agreementId && r.type === type && r.status === 'pending'; });
  if (dup) return { ok: false, error: 'في بلاغ قيد المراجعة بنفس النوع على نفس الاتفاق بالفعل' };
  var pendingCount = state.reports.filter(function (r) { return r.patientId === patientId && r.status === 'pending'; }).length;
  if (pendingCount >= 2) return { ok: false, error: 'في بلاغان قيد المراجعة لهذه الحالة بالفعل — استنى نتيجة المراجعة' };
  var rep = {
    id: 'rep' + (state.seq++),
    patientId: patientId,
    patientName: p.name,
    agreementId: agreementId,
    type: type,
    label: v.label,
    points: v.points,
    totalPoints: p.points,
    action: 'قيد المراجعة — لم تُحتسب نقاط بعد',
    details: details || '',
    response: '',
    status: 'pending',
    date: todayISO()
  };
  state.reports.push(rep);
  return { ok: true, report: rep };
}

/* مراجعة الإدارة: التأكيد بيحتسب النقاط ويطبق البلوك المتدرج،
   والرفض بيلغي البلاغ من غير أي أثر. */
function reviewReport(state, reportId, decision) {
  var rep = state.reports.find(function (r) { return r.id === reportId; });
  if (!rep) return { ok: false, error: 'البلاغ غير موجود' };
  if (rep.status !== 'pending') return { ok: false, error: 'البلاغ اتراجع بالفعل (' + rep.status + ')' };
  if (decision !== 'confirmed' && decision !== 'rejected') return { ok: false, error: 'القرار لازم يكون تأكيد أو رفض' };
  var p = findPatient(state, rep.patientId);
  if (decision === 'rejected') {
    rep.status = 'rejected';
    rep.action = 'مرفوض بعد المراجعة — لم تُحتسب نقاط';
    return { ok: true, report: rep };
  }
  rep.status = 'confirmed';
  if (p) {
    p.points += rep.points;
    p.offences += 1;
    rep.totalPoints = p.points;
    var bs = applyPointsToPatient(state, p);
    rep.action = bs.level === 'سليم' ? 'سليم' : bs.level;
  }
  return { ok: true, report: rep };
}

function respondToReport(state, reportId, text) {
  var rep = state.reports.find(function (r) { return r.id === reportId; });
  if (!rep) return { ok: false, error: 'البلاغ غير موجود' };
  text = (text || '').trim();
  if (!text) return { ok: false, error: 'اكتب توضيحك أولاً' };
  rep.response = text;
  return { ok: true, report: rep };
}

/* بلاغ على الدكتور — نفس القواعد تنطبق على الدكتور. */
function reportDoctor(state, agreementId, type, details) {
  var ag = state.agreements.find(function (a) { return a.id === agreementId; });
  if (!ag) return { ok: false, error: 'الاتفاق غير موجود' };
  var v = DOCTOR_VIOLATIONS[type];
  if (!v) return { ok: false, error: 'نوع المخالفة غير صحيح' };
  if (ag.stageIndex < 1) return { ok: false, error: 'البلاغ بعد التأكيد فقط' };
  var dup = state.doctorReports.find(function (r) { return r.agreementId === agreementId && r.type === type && r.status === 'pending'; });
  if (dup) return { ok: false, error: 'في بلاغ قيد المراجعة بنفس النوع على نفس الاتفاق بالفعل' };
  var rep = {
    id: 'drep' + (state.seq++),
    agreementId: agreementId, patientName: ag.patientName,
    type: type, label: v.label, points: v.points,
    details: details || '', response: '', status: 'pending', date: todayISO()
  };
  state.doctorReports.push(rep);
  return { ok: true, report: rep };
}

function reviewDoctorReport(state, reportId, decision) {
  var rep = state.doctorReports.find(function (r) { return r.id === reportId; });
  if (!rep) return { ok: false, error: 'البلاغ غير موجود' };
  if (rep.status !== 'pending') return { ok: false, error: 'البلاغ اتراجع بالفعل' };
  if (decision === 'rejected') { rep.status = 'rejected'; return { ok: true, report: rep }; }
  if (decision !== 'confirmed') return { ok: false, error: 'القرار لازم يكون تأكيد أو رفض' };
  rep.status = 'confirmed';
  state.doctor.points += rep.points;
  state.doctor.offences += 1;
  refreshDoctorBlock(state);
  return { ok: true, report: rep };
}

function respondToDoctorReport(state, reportId, text) {
  var rep = state.doctorReports.find(function (r) { return r.id === reportId; });
  if (!rep) return { ok: false, error: 'البلاغ غير موجود' };
  text = (text || '').trim();
  if (!text) return { ok: false, error: 'اكتب توضيحك أولاً' };
  rep.response = text;
  return { ok: true, report: rep };
}

/* ---------- إدارة: رفع بلوك، إيقاف، توثيق دكتور ---------- */
function liftBlock(state, patientId) {
  var p = findPatient(state, patientId);
  if (!p) return { ok: false, error: 'الحالة غير موجودة' };
  if (!p.block) return { ok: false, error: 'الحالة مش محظورة أصلاً' };
  p.block = null;
  p.lastBlockOffences = p.offences;
  p.status = p.suspended ? 'موقوف من الإدارة' : 'متاح';
  return { ok: true, patient: p };
}

function suspendPatient(state, patientId) {
  var p = findPatient(state, patientId);
  if (!p) return { ok: false, error: 'الحالة غير موجودة' };
  p.suspended = true;
  p.status = 'موقوف من الإدارة';
  return { ok: true, patient: p };
}

function unsuspendPatient(state, patientId) {
  var p = findPatient(state, patientId);
  if (!p) return { ok: false, error: 'الحالة غير موجودة' };
  p.suspended = false;
  refreshPatientBlock(state, p);
  return { ok: true, patient: p };
}

function verifyDoctor(state) {
  if (!state.doctor.idProof) return { ok: false, error: 'الدكتور لسه مقدمش إثبات (كارنيه أو إثبات قيد)' };
  state.doctor.verified = true;
  refreshDoctorBlock(state);
  return { ok: true };
}

function unverifyDoctor(state) {
  state.doctor.verified = false;
  refreshDoctorBlock(state);
  return { ok: true };
}

/* ---------- تسجيل متطوع ---------- */
function registerVolunteer(state, data) {
  if (!data || !data.name || !data.name.trim()) return { ok: false, error: 'اكتب الاسم الأول' };
  if (!data.consent) return { ok: false, error: 'لازم توافق صراحةً على المشاركة قبل التسجيل' };
  if (!data.phone || !validEgyptPhone(data.phone)) return { ok: false, error: 'اكتب رقم تليفون مصري صحيح (11 رقم يبدأ بـ 01)' };
  if (!data.district || !data.district.trim()) return { ok: false, error: 'اكتب الحي / المنطقة بالتفصيل' };
  var p = {
    id: 'p' + Date.now().toString(36),
    ownerUid: state.authUid || null,   /* يربط المتطوع بحسابه لو مسجّل دخول */
    name: 'أ. ' + data.name.trim() + ' (متطوع جديد)',
    diag: data.diag || 'باطنة',
    area: data.area || 'القاهرة',
    district: data.district.trim(),
    phone: String(data.phone).replace(/[\s-]/g, ''),
    baseCommitment: 80,
    commitment: 80,
    points: 0,
    offences: 0,
    times: data.times || 'حسب الاتفاق',
    status: 'متاح',
    block: null,
    lastBlockOffences: 0,
    suspended: false
  };
  state.patients.push(p);
  return { ok: true, patient: p };
}

/* ---------- واجهة المتصفح ---------- */
var state = null;
var selectedChatId = '';

function el(id) { return document.getElementById(id); }
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function askConfirm(msg) {
  if (typeof confirm === 'function') return confirm(msg);
  return true;
}

function showTab(name) {
  document.querySelectorAll('.tab').forEach(function (t) {
    var active = t.dataset.tab === name;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.screen').forEach(function (s) { s.classList.toggle('hidden', s.id !== 'screen-' + name); });
  if (name === 'chat') renderChat();
  if (name === 'agreements') renderAgreements();
  if (name === 'admin') renderAdmin();
  if (name === 'profile') renderProfile();
}

function doctorLabel() {
  var d = state.doctor;
  return d.name + ' — امتياز، ' + d.university;
}

function renderHome() {
  var d = daysUntilExam(state);
  el('countNum').textContent = d >= 0 ? d : 0;
  el('countUnit').textContent = d === 1 ? 'يوم واحد متبقٍ' : 'يوم متبقٍ';
  el('doctorName').textContent = doctorLabel();
  var ds = refreshDoctorBlock(state);
  var banner = el('doctorStatus');
  banner.textContent = state.doctor.verified
    ? '✅ دكتور موثّق (' + ds + ')'
    : '⚠️ الدكتور لسه غير موثّق — أكمل بياناتك في تبويب "ملفي" وقدّم الكارنيه أو إثبات القيد';
  banner.className = 'warn-banner ' + (state.doctor.verified ? 'ok' : 'warn');
  el('examDateInput').value = state.examDate;
  el('examAreaInput').value = state.examArea;
  el('specialtyInput').value = state.specialty;
  el('neededInput').value = state.neededDiag;
  el('casesNeededInput').value = state.casesNeeded;
  el('statAgreements').textContent = state.agreements.length;
  el('statConfirmed').textContent = state.agreements.filter(function (a) { return a.stageIndex >= 1; }).length;
  el('statAvailable').textContent = state.patients.filter(function (p) { return !isPatientBlocked(state, p); }).length;
  el('statBlocked').textContent = state.patients.filter(function (p) { return isPatientBlocked(state, p); }).length;
  el('remindersList').innerHTML = remindersFor(state).map(function (r) {
    return '<li>⏰ <strong>' + esc(r.label) + '</strong> — ' + esc(r.date) + '</li>';
  }).join('');
  var sugg = suggestedMatches(state, 3);
  el('suggestedList').innerHTML = sugg.length
    ? sugg.map(function (m) {
      return '<div class="patient suggested"><h3>⭐ ' + esc(m.patient.name) + ' — ' + esc(m.patient.diag) + '</h3>' +
        '<p>' + esc(m.reason) + '</p>' +
        '<button class="btn btn-primary btn-small" data-book="' + m.patient.id + '">📅 احجز هذه الحالة</button></div>';
    }).join('')
    : '<p class="empty">لا توجد اقتراحات مطابقة حالياً — جرّب تغيير التشخيص المطلوب أو المنطقة.</p>';
  el('suggestedList').querySelectorAll('[data-book]').forEach(function (b) {
    b.addEventListener('click', function () { bookFromButton(b.dataset.book); });
  });
}

function bookFromButton(patientId) {
  var r = bookPatient(state, patientId);
  if (!r.ok) { alert(r.error); return; }
  saveState(state); renderHome(); renderPatients(); renderAgreements(); renderChatSelect();
  alert('✅ تم إنشاء طلب الحجز مع ' + r.agreement.patientName + ' — روح لتبويب "اتفاقاتي" للتأكيد.');
}

function renderPatients() {
  var q = el('searchInput').value;
  var list = filterPatients(state, q, el('filterDiag').value, el('filterArea').value, parseInt(el('filterCommit').value || '0', 10));
  var suggIds = {};
  suggestedMatches(state, 99).forEach(function (m) { suggIds[m.patient.id] = m.reason; });
  if (!list.length) { el('patientsList').innerHTML = '<p class="empty">لا توجد حالات مطابقة للبحث.</p>'; return; }
  el('patientsList').innerHTML = list.map(function (p) {
    refreshPatientBlock(state, p);
    var bs = blockStatus(p.points, p.offences);
    var blocked = isPatientBlocked(state, p);
    var phoneLine = p.phone
      ? '<p>📞 رقم التليفون: <strong>' + esc(maskPhone(p.phone)) + '</strong> — يظهر كاملاً بعد تأكيد الطرفين.</p>'
      : '<p>📞 رقم التليفون غير مسجل بعد.</p>';
    return '<div class="patient"><h3>' + esc(p.name) + ' ' +
      '<span class="badge ' + bs.cls + '">' + bs.label + '</span>' +
      (suggIds[p.id] ? ' <span class="badge badge-ok">⭐ مقترحة لك</span>' : '') + '</h3>' +
      '<p>🩺 التشخيص: <strong>' + esc(p.diag) + '</strong> · 📍 ' + esc(p.area) + ' — ' + esc(p.district) + '</p>' +
      '<p>⭐ درجة الالتزام: <strong>' + p.commitment + '%</strong> · ⚠️ نقاط المخالفة المؤكدة: <strong>' + p.points + '</strong> (' + p.offences + ' مخالفة مؤكدة)</p>' +
      (suggIds[p.id] ? '<p class="hint">ليه مقترحة؟ ' + esc(suggIds[p.id]) + '</p>' : '') +
      '<p>🕐 ' + esc(p.times) + '</p>' + phoneLine +
      (blocked
        ? '<p class="hint">هذه الحالة محظورة حالياً (' + esc(p.status) + ') ولا يمكن حجزها.</p>'
        : '<button class="btn btn-primary btn-small" data-book="' + p.id + '">📅 احجز هذه الحالة</button>') +
      '</div>';
  }).join('');
  el('patientsList').querySelectorAll('[data-book]').forEach(function (b) {
    b.addEventListener('click', function () { bookFromButton(b.dataset.book); });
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
    var sentReminders = ag.reminders.filter(function (r) { return r.sent; }).length;
    var d1 = ag.reminders.find(function (r) { return r.key === 'd1'; });
    var html = '<div class="patient"><h3>' + esc(ag.patientName) + ' — ' + esc(ag.diag) + '</h3>' +
      '<p>📅 الامتحان: ' + esc(ag.examDate) + ' · أُنشئ: ' + esc(ag.created) + '</p>' +
      '<p>📍 المكان: ' + esc(ag.meetingPlace) + ' · 🕐 ' + esc(ag.meetingTime) + '</p>' +
      '<p>⏰ التذكيرات: ' + sentReminders + ' من ' + ag.reminders.length + ' اتبعتت' +
      (ag.patientConfirmed ? ' · ✅ الحالة أكدت حضورها' : '') + '</p>' +
      stageHtml(ag);
    if (ag.stage === 'ملغي') html += '<span class="badge badge-gray">❌ ملغي</span> ';
    if (ag.stage === 'مكتمل') html += '<span class="badge badge-ok">✅ مكتمل</span> ';
    if (ag.stageIndex < 1) html += '<button class="btn btn-primary btn-small" data-confirm="' + ag.id + '">✅ تأكيد الاتفاق</button>';
    if (ag.stageIndex >= 1 && ag.stageIndex < 3) html += '<button class="btn btn-primary btn-small" data-remind="' + ag.id + '">⏰ إرسال التذكيرات المستحقة</button>';
    if (d1 && d1.sent && !ag.patientConfirmed && ag.stageIndex >= 1 && ag.stageIndex < 3) html += '<button class="btn btn-small" data-patient-confirm="' + ag.id + '">🙋‍♀️ تأكيد حضور الحالة (من طرف المريض)</button>';
    if (ag.stageIndex >= 1 && ag.stageIndex < 3) html += '<button class="btn btn-primary btn-small" data-attend="' + ag.id + '">✅ تأكيد حضور الحالة</button>';
    if (ag.stageIndex >= 3 && ag.stage !== 'مكتمل') {
      html += '<label>⭐ تقييم الحالة (1–5): <select data-rate-stars="' + ag.id + '"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></label>' +
        '<input type="text" placeholder="تعليق على التجربة (اختياري)" data-rate-comment="' + ag.id + '">' +
        '<button class="btn btn-small" data-rate="' + ag.id + '">⭐ قيّم الحالة</button>' +
        '<label>⭐ تقييم الدكتور من الحالة (1–5): <select data-drate-stars="' + ag.id + '"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></label>' +
        '<button class="btn btn-small" data-drate="' + ag.id + '">⭐ الحالة تقيّم الدكتور</button>';
    }
    if (ag.rating) html += '<span class="badge badge-ok">⭐ تقييمك للحالة: ' + ag.rating + '/5' + (ag.ratingComment ? ' — ' + esc(ag.ratingComment) : '') + '</span> ';
    if (ag.doctorRating) html += '<span class="badge badge-ok">⭐ تقييم الحالة للدكتور: ' + ag.doctorRating + '/5</span> ';
    if (ag.stageIndex <= 1) html += '<button class="btn btn-small" data-cancel="' + ag.id + '">❌ إلغاء الاتفاق</button>';
    html += '<button class="btn btn-small" data-chat="' + ag.id + '">💬 افتح الشات</button>';
    html += '<div class="meeting-edit"><label>المكان: <input type="text" value="' + esc(ag.meetingPlace) + '" data-place="' + ag.id + '"></label>' +
      '<label>المعاد: <input type="text" value="' + esc(ag.meetingTime) + '" data-time="' + ag.id + '"></label>' +
      '<button class="btn btn-small" data-save-meeting="' + ag.id + '">💾 حفظ المكان والمعاد</button></div>';
    html += '<button class="btn btn-small" data-report-doctor="' + ag.id + '">⚠️ بلاغ على الدكتور في هذا الاتفاق</button>';
    html += '</div>';
    return html;
  }).join('');
  bindAgreementButtons();
  // قائمة البلاغات — اختيار الاتفاق إلزامي
  el('reportPatient').innerHTML = state.patients.map(function (p) {
    return '<option value="' + p.id + '">' + esc(p.name) + ' — ' + esc(p.diag) + ' (' + p.points + ' نقطة مؤكدة)</option>';
  }).join('');
  refreshReportAgreements();
  el('reportsList').innerHTML = state.reports.map(function (r) {
    var statusBadge = r.status === 'pending' ? '<span class="badge badge-warn">⏳ قيد المراجعة</span>'
      : r.status === 'confirmed' ? '<span class="badge badge-block">✅ مؤكد</span>'
      : '<span class="badge badge-gray">❌ مرفوض</span>';
    return '<div class="report"><strong>' + esc(r.patientName) + '</strong> — ' + esc(r.label) +
      ' (+' + r.points + ' نقطة) ' + statusBadge + '<br>' +
      'الاتفاق: ' + esc(r.agreementId) + ' · ' + esc(r.date) + '<br>' +
      (r.details ? 'تفاصيل: ' + esc(r.details) + '<br>' : '') +
      'الإجراء: <strong>' + esc(r.action) + '</strong><br>' +
      (r.response ? '💬 رد الحالة: ' + esc(r.response) : '<em>الحالة لم ترد بعد — لها حق الرد وتوضيح ظرفها.</em>') +
      '<div class="respond-box"><input type="text" placeholder="رد الحالة / توضيح الظرف…" data-respond-text="' + r.id + '">' +
      '<button class="btn btn-small" data-respond="' + r.id + '">💬 إرسال الرد</button></div>' +
      '</div>';
  }).join('') || '<p class="empty">لا توجد بلاغات بعد.</p>';
  el('reportsList').querySelectorAll('[data-respond]').forEach(function (b) {
    b.addEventListener('click', function () {
      var input = el('reportsList').querySelector('[data-respond-text="' + b.dataset.respond + '"]');
      var r = respondToReport(state, b.dataset.respond, input ? input.value : '');
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements();
    });
  });
}

function refreshReportAgreements() {
  var pid = el('reportPatient').value;
  var ags = state.agreements.filter(function (a) { return a.patientId === pid && FINAL_STAGES.indexOf(a.stage) === -1; });
  el('reportAgreement').innerHTML = ags.length
    ? ags.map(function (a) { return '<option value="' + a.id + '">' + esc(a.patientName) + ' — ' + esc(a.examDate) + ' (' + esc(a.stage) + ')</option>'; }).join('')
    : '<option value="">لا يوجد اتفاق قائم مع هذه الحالة — البلاغ يحتاج اتفاقاً</option>';
}

function bindAgreementButtons() {
  el('agreementsList').querySelectorAll('[data-confirm]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = confirmAgreement(state, b.dataset.confirm);
      if (r.ok) { saveState(state); renderAgreements(); renderHome(); renderChatSelect(); alert('✅ تم تأكيد الاتفاق — التواصل الآن من الشات الداخلي.'); }
    });
  });
  el('agreementsList').querySelectorAll('[data-remind]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = sendDueReminders(state, b.dataset.remind);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements();
      alert(r.sent.length ? '⏰ اتبعتت التذكيرات: ' + r.sent.join('، ') : '⏰ مفيش تذكيرات مستحقة دلوقتي.');
    });
  });
  el('agreementsList').querySelectorAll('[data-patient-confirm]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = patientConfirmAttendance(state, b.dataset.patientConfirm);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements();
      alert('✅ الحالة أكدت حضورها يوم الامتحان.');
    });
  });
  el('agreementsList').querySelectorAll('[data-attend]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = confirmAttendance(state, b.dataset.attend);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements(); renderHome(); alert('✅ تم تأكيد حضور الحالة. شكراً!');
    });
  });
  el('agreementsList').querySelectorAll('[data-rate]').forEach(function (b) {
    b.addEventListener('click', function () {
      var stars = el('agreementsList').querySelector('[data-rate-stars="' + b.dataset.rate + '"]');
      var comment = el('agreementsList').querySelector('[data-rate-comment="' + b.dataset.rate + '"]');
      var r = rateAgreement(state, b.dataset.rate, stars ? stars.value : 5, comment ? comment.value : '');
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements(); renderHome();
    });
  });
  el('agreementsList').querySelectorAll('[data-drate]').forEach(function (b) {
    b.addEventListener('click', function () {
      var stars = el('agreementsList').querySelector('[data-drate-stars="' + b.dataset.drate + '"]');
      var r = patientRateDoctor(state, b.dataset.drate, stars ? stars.value : 5, '');
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements(); alert('✅ تم تسجيل تقييم الحالة للدكتور.');
    });
  });
  el('agreementsList').querySelectorAll('[data-cancel]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (!askConfirm('متأكد إنك عايز تلغي الاتفاق ده؟ الحالة هتقدر تتحجز تاني بعد الإلغاء.')) return;
      var r = cancelAgreement(state, b.dataset.cancel, 'doctor');
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements(); renderHome(); renderPatients();
      var msg = '❌ تم إلغاء الاتفاق.';
      if (r.replacement) msg += ' بديل مقترح: ' + r.replacement.patient.name + ' (' + r.replacement.reason + ') — احجزه من تبويب الحالات.';
      alert(msg);
    });
  });
  el('agreementsList').querySelectorAll('[data-save-meeting]').forEach(function (b) {
    b.addEventListener('click', function () {
      var place = el('agreementsList').querySelector('[data-place="' + b.dataset.saveMeeting + '"]');
      var time = el('agreementsList').querySelector('[data-time="' + b.dataset.saveMeeting + '"]');
      var r = updateAgreementMeeting(state, b.dataset.saveMeeting, place ? place.value : '', time ? time.value : '');
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements(); alert('✅ تم حفظ المكان والمعاد.');
    });
  });
  el('agreementsList').querySelectorAll('[data-chat]').forEach(function (b) {
    b.addEventListener('click', function () { selectedChatId = b.dataset.chat; showTab('chat'); renderChat(); });
  });
  el('agreementsList').querySelectorAll('[data-report-doctor]').forEach(function (b) {
    b.addEventListener('click', function () {
      var type = 'doctor_cancel';
      var r = reportDoctor(state, b.dataset.reportDoctor, type, 'بلاغ من الدكتور على نفسه/من الحالة: إلغاء من غير سبب');
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAgreements(); renderAdmin();
      alert('✅ تم إرسال بلاغ على الدكتور — قيد المراجعة في تبويب الإدارة، ولم تُحتسب نقاط بعد.');
    });
  });
}

function renderChatSelect() {
  var prev = selectedChatId || el('chatAgreement').value;
  el('chatAgreement').innerHTML = state.agreements.length
    ? state.agreements.map(function (a) { return '<option value="' + a.id + '">' + esc(a.patientName) + ' — ' + esc(a.examDate) + '</option>'; }).join('')
    : '<option value="">لا توجد اتفاقات بعد</option>';
  if (prev && state.agreements.find(function (a) { return a.id === prev; })) {
    el('chatAgreement').value = prev;
    selectedChatId = prev;
  } else if (state.agreements.length) {
    selectedChatId = el('chatAgreement').value;
  }
}

function renderChat() {
  renderChatSelect();
  var id = el('chatAgreement').value;
  selectedChatId = id;
  var box = el('chatBox');
  if (!id || !state.chats[id]) {
    box.innerHTML = '<p class="empty">لا يوجد شات بعد — احجز حالة من تبويب الحالات أولاً.</p>';
    el('phoneHint').textContent = '📞 رقم التليفون مخفي — يظهر كاملاً بعد تأكيد الطرفين.';
    return;
  }
  var ag = state.agreements.find(function (a) { return a.id === id; });
  box.innerHTML = state.chats[id].map(function (m) {
    var cls = m.from === 'doctor' ? 'me' : (m.from === 'system' ? '' : 'them');
    if (m.from === 'system') return '<p class="hint" style="text-align:center">' + esc(m.text) + '</p>';
    return '<div class="bubble ' + cls + '">' + esc(m.text) + '</div>';
  }).join('');
  box.scrollTop = box.scrollHeight;
  var p = ag ? findPatient(state, ag.patientId) : null;
  if (ag && ag.stageIndex >= 1 && p && p.phone) {
    el('phoneHint').textContent = '📞 تم تأكيد الطرفين — رقم تليفون الحالة: ' + p.phone;
  } else if (p && p.phone) {
    el('phoneHint').textContent = '📞 رقم التليفون: ' + maskPhone(p.phone) + ' — يظهر كاملاً بعد تأكيد الطرفين.';
  } else {
    el('phoneHint').textContent = '📞 رقم التليفون مخفي — يظهر كاملاً بعد تأكيد الطرفين.';
  }
}

function renderSyncStatus() {
  if (typeof document === 'undefined') return;
  var s = el('syncStatus');
  if (!s) return;
  if (!authUser) { s.textContent = ''; return; }
  s.textContent = fbSyncStatus === 'syncing' ? '☁️ جارٍ المزامنة مع Firebase…'
    : fbSyncStatus === 'synced' ? '☁️ تمت المزامنة مع Firebase — بياناتك محفوظة في السحابة.'
    : fbSyncStatus === 'error' ? '⚠️ تعذّرت المزامنة — بياناتك محفوظة محلياً وستُزامَن لاحقاً.'
    : '';
}

/* حالة الحساب في تبويب "ملفي" — بتتحدث مع تغيّر المصادقة. */
function renderAuth() {
  if (typeof document === 'undefined') return;
  var status = el('authStatus');
  var signUpBtn = el('authSignUpBtn');
  var signInBtn = el('authSignInBtn');
  var signOutBtn = el('authSignOutBtn');
  if (!status) return;
  if (authUser) {
    status.textContent = '✅ مسجّل دخول: ' + (authUser.email || authUser.uid) +
      ' (' + (authRole === 'doctor' ? 'دكتور امتياز' : 'مريض متطوع') + ') — اتفاقاتك وشاتك بيتزامنوا لحظياً.';
    if (signUpBtn) signUpBtn.style.display = 'none';
    if (signInBtn) signInBtn.style.display = 'none';
    if (signOutBtn) signOutBtn.style.display = '';
  } else {
    status.textContent = fbReady
      ? '📴 وضع تجريبي محلي — مش مسجّل دخول. سجّل دخولك عشان تتزامن بياناتك.'
      : '📴 وضع تجريبي محلي — مش مسجّل دخول (Firebase غير متاح حالياً، تحقق من الاتصال).';
    if (signUpBtn) signUpBtn.style.display = '';
    if (signInBtn) signInBtn.style.display = '';
    if (signOutBtn) signOutBtn.style.display = 'none';
  }
  renderSyncStatus();
}

function renderProfile() {
  var d = state.doctor;
  el('docNameInput').value = d.name;
  el('docUnivInput').value = d.university;
  el('docHospInput').value = d.hospital;
  el('docAreaInput').value = d.area;
  el('docSpecInput').value = d.specialty;
  el('docProofName').textContent = d.idProof ? '📎 الملف المرفق: ' + d.idProof : 'لم يتم إرفاق إثبات بعد';
  var status = refreshDoctorBlock(state);
  el('docStatus').innerHTML = '<strong>حالة التوثيق:</strong> ' + (d.verified ? '✅ موثّق' : '⚠️ غير موثّق — قدّم الكارنيه أو إثبات القيد، وستتم المراجعة من الإدارة') +
    '<br><strong>الحالة الحالية:</strong> ' + esc(status) +
    '<br><strong>نقاط المخالفة المؤكدة:</strong> ' + d.points + ' (' + d.offences + ' مخالفة مؤكدة)';
  renderAuth();
}

function renderAdmin() {
  var pending = state.reports.filter(function (r) { return r.status === 'pending'; });
  el('adminReports').innerHTML = pending.length ? pending.map(function (r) {
    return '<div class="report"><strong>' + esc(r.patientName) + '</strong> — ' + esc(r.label) + ' (+' + r.points + ' نقطة)<br>' +
      'الاتفاق: ' + esc(r.agreementId) + ' · ' + esc(r.date) + '<br>' +
      (r.details ? 'تفاصيل: ' + esc(r.details) + '<br>' : '') +
      (r.response ? '💬 رد الحالة: ' + esc(r.response) + '<br>' : '') +
      '<button class="btn btn-primary btn-small" data-review="' + r.id + '" data-decision="confirmed">✅ تأكيد المخالفة (احتساب النقاط)</button>' +
      '<button class="btn btn-small" data-review="' + r.id + '" data-decision="rejected">❌ رفض البلاغ</button></div>';
  }).join('') : '<p class="empty">لا توجد بلاغات قيد المراجعة.</p>';
  el('adminReports').querySelectorAll('[data-review]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = reviewReport(state, b.dataset.review, b.dataset.decision);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAdmin(); renderPatients(); renderHome();
      alert(b.dataset.decision === 'confirmed' ? '✅ تم تأكيد المخالفة واحتساب النقاط.' : '❌ تم رفض البلاغ — لم تُحتسب نقاط.');
    });
  });
  var dpending = state.doctorReports.filter(function (r) { return r.status === 'pending'; });
  el('adminDoctorReports').innerHTML = dpending.length ? dpending.map(function (r) {
    return '<div class="report"><strong>بلاغ على الدكتور</strong> — ' + esc(r.label) + ' (+' + r.points + ' نقطة)<br>' +
      'الاتفاق: ' + esc(r.agreementId) + ' · ' + esc(r.date) + '<br>' +
      (r.response ? '💬 رد الدكتور: ' + esc(r.response) + '<br>' : '') +
      '<button class="btn btn-primary btn-small" data-dreview="' + r.id + '" data-decision="confirmed">✅ تأكيد</button>' +
      '<button class="btn btn-small" data-dreview="' + r.id + '" data-decision="rejected">❌ رفض</button></div>';
  }).join('') : '<p class="empty">لا توجد بلاغات على الدكتور قيد المراجعة.</p>';
  el('adminDoctorReports').querySelectorAll('[data-dreview]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = reviewDoctorReport(state, b.dataset.dreview, b.dataset.decision);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAdmin(); renderHome();
      alert('✅ تمت مراجعة بلاغ الدكتور.');
    });
  });
  var blocked = state.patients.filter(function (p) { return isPatientBlocked(state, p); });
  el('adminBlocked').innerHTML = blocked.length ? blocked.map(function (p) {
    return '<div class="patient"><h3>' + esc(p.name) + '</h3><p>' + esc(p.status) + ' · نقاط مؤكدة: ' + p.points + ' · مخالفات مؤكدة: ' + p.offences + '</p>' +
      '<button class="btn btn-small" data-lift="' + p.id + '">🔓 رفع البلوك</button>' +
      '<button class="btn btn-small" data-unsuspend="' + p.id + '">🔓 إلغاء الإيقاف</button></div>';
  }).join('') : '<p class="empty">لا توجد حالات محظورة حالياً.</p>';
  el('adminBlocked').querySelectorAll('[data-lift]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = liftBlock(state, b.dataset.lift);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAdmin(); renderPatients(); renderHome(); alert('✅ تم رفع البلوك عن الحالة.');
    });
  });
  el('adminBlocked').querySelectorAll('[data-unsuspend]').forEach(function (b) {
    b.addEventListener('click', function () {
      var r = unsuspendPatient(state, b.dataset.unsuspend);
      if (!r.ok) { alert(r.error); return; }
      saveState(state); renderAdmin(); renderPatients(); renderHome(); alert('✅ تم إلغاء الإيقاف.');
    });
  });
  el('adminDoctor').innerHTML = '<p><strong>' + esc(state.doctor.name) + '</strong> — ' + esc(state.doctor.university) + ' · ' + esc(state.doctor.hospital) + '</p>' +
    '<p>إثبات: ' + (state.doctor.idProof ? esc(state.doctor.idProof) : 'لم يُرفق بعد') + ' · موثّق: ' + (state.doctor.verified ? '✅ نعم' : '⚠️ لا') + '</p>' +
    '<p>نقاط مؤكدة: ' + state.doctor.points + ' · مخالفات مؤكدة: ' + state.doctor.offences + ' · الحالة: ' + esc(state.doctor.status) + '</p>' +
    (state.doctor.verified
      ? '<button class="btn btn-small" data-unverify="1">إلغاء التوثيق</button>'
      : '<button class="btn btn-primary btn-small" data-verify="1">✅ توثيق الدكتور</button>');
  var vb = el('adminDoctor').querySelector('[data-verify]');
  if (vb) vb.addEventListener('click', function () {
    var r = verifyDoctor(state);
    if (!r.ok) { alert(r.error); return; }
    saveState(state); renderAdmin(); renderHome(); alert('✅ تم توثيق الدكتور.');
  });
  var uv = el('adminDoctor').querySelector('[data-unverify]');
  if (uv) uv.addEventListener('click', function () {
    unverifyDoctor(state); saveState(state); renderAdmin(); renderHome();
  });
  el('adminSuspendList').innerHTML = state.patients.map(function (p) {
    return '<div class="patient"><h3>' + esc(p.name) + '</h3><p>' + esc(p.status) + '</p>' +
      (p.suspended
        ? '<button class="btn btn-small" data-unsuspend2="' + p.id + '">🔓 إلغاء الإيقاف</button>'
        : '<button class="btn btn-small" data-suspend="' + p.id + '">🚫 إيقاف الحساب</button>') + '</div>';
  }).join('');
  el('adminSuspendList').querySelectorAll('[data-suspend]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (!askConfirm('متأكد من إيقاف حساب هذه الحالة؟')) return;
      suspendPatient(state, b.dataset.suspend); saveState(state); renderAdmin(); renderPatients(); renderHome();
    });
  });
  el('adminSuspendList').querySelectorAll('[data-unsuspend2]').forEach(function (b) {
    b.addEventListener('click', function () {
      unsuspendPatient(state, b.dataset.unsuspend2); saveState(state); renderAdmin(); renderPatients(); renderHome();
    });
  });
}

function init() {
  state = loadState();
  authRole = state.authRole || 'doctor';
  saveState(state);
  renderHome();
  renderPatients();
  renderAgreements();
  renderChatSelect();
  renderProfile();
  renderAdmin();
  renderAuth();

  /* Firebase: الجسر (module) بيتحمّل بعد app.js، فبنستنى إشارة الجاهزية
     وكمان بنحاول فوراً لو كان جاهزاً بالفعل. */
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('imtiaz-firebase-ready', maybeInitFirebase);
  }
  maybeInitFirebase();

  /* المصادقة — تسجيل / دخول / خروج (البريد وكلمة السر). */
  el('authSignUpBtn').addEventListener('click', function () {
    el('authMsg').textContent = '⏳ جارٍ إنشاء الحساب…';
    state.authRole = el('authRole').value;
    signUpWithFirebase(el('authEmail').value, el('authPassword').value, el('authName').value, el('authRole').value).then(function (r) {
      if (!r.ok) { el('authMsg').textContent = '⚠️ ' + r.error; return; }
      el('authMsg').textContent = '✅ تم إنشاء حسابك وتسجيل دخولك — بياناتك هتتزامن مع Firebase.';
      el('authPassword').value = '';
      renderAuth(); renderHome(); renderProfile();
    });
  });
  el('authSignInBtn').addEventListener('click', function () {
    el('authMsg').textContent = '⏳ جارٍ تسجيل الدخول…';
    state.authRole = el('authRole').value;
    signInWithFirebase(el('authEmail').value, el('authPassword').value).then(function (r) {
      if (!r.ok) { el('authMsg').textContent = '⚠️ ' + r.error; return; }
      el('authMsg').textContent = '✅ أهلاً بعودتك — تم تحميل بياناتك من Firebase.';
      el('authPassword').value = '';
      renderAuth(); renderHome(); renderProfile();
    });
  });
  el('authSignOutBtn').addEventListener('click', function () {
    signOutFirebase().then(function () {
      el('authMsg').textContent = '🚪 تم تسجيل الخروج — بياناتك المحلية ما زالت على جهازك.';
      renderAuth();
    });
  });

  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { showTab(t.dataset.tab); });
  });
  ['searchInput', 'filterDiag', 'filterArea', 'filterCommit'].forEach(function (id) {
    el(id).addEventListener('input', renderPatients);
    el(id).addEventListener('change', renderPatients);
  });
  el('saveExamBtn').addEventListener('click', function () {
    var r = saveExam(state, {
      examDate: el('examDateInput').value,
      examArea: el('examAreaInput').value,
      specialty: el('specialtyInput').value,
      neededDiag: el('neededInput').value,
      casesNeeded: el('casesNeededInput').value
    });
    if (!r.ok) { el('examMsg').textContent = '⚠️ ' + r.error; return; }
    saveState(state); renderHome(); renderPatients();
    el('examMsg').textContent = '✅ تم حفظ بيانات الامتحان.' + (r.note || '');
  });
  el('reportPatient').addEventListener('change', refreshReportAgreements);
  el('reportBtn').addEventListener('click', function () {
    var r = reportViolation(state, el('reportPatient').value, el('reportType').value, el('reportDetails').value, el('reportAgreement').value);
    if (!r.ok) { el('reportMsg').textContent = '⚠️ ' + r.error; return; }
    saveState(state); renderAgreements(); renderPatients(); renderHome(); renderAdmin();
    el('reportMsg').textContent = '✅ تم إرسال البلاغ — قيد المراجعة من الإدارة، ولم تُحتسب أي نقاط بعد. للحالة حق الرد وتوضيح ظرفها.';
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
      district: el('volDistrict').value,
      phone: el('volPhone').value,
      times: el('volTimes').value,
      consent: el('volConsent').checked
    });
    if (!r.ok) { el('volMsg').textContent = '⚠️ ' + r.error; return; }
    saveState(state); renderPatients(); renderHome();
    el('volMsg').textContent = '✅ تم تسجيلك كمتطوع بنجاح — درجة التزامك البدائية 80%، وتزيد مع التزامك بالمواعيد.';
    el('volName').value = ''; el('volTimes').value = ''; el('volPhone').value = ''; el('volDistrict').value = ''; el('volConsent').checked = false;
  });
  el('saveDoctorBtn').addEventListener('click', function () {
    var file = el('docProofInput').files && el('docProofInput').files[0];
    var r = saveDoctorProfile(state, {
      name: el('docNameInput').value,
      university: el('docUnivInput').value,
      hospital: el('docHospInput').value,
      area: el('docAreaInput').value,
      specialty: el('docSpecInput').value,
      idProof: file ? file.name : state.doctor.idProof
    });
    if (!r.ok) { el('docMsg').textContent = '⚠️ ' + r.error; return; }
    saveState(state); renderProfile(); renderHome(); renderAdmin();
    el('docMsg').textContent = r.needsVerification ? '✅ تم حفظ بياناتك — بانتظار توثيق الإدارة بعد مراجعة الإثبات.' : '✅ تم حفظ بياناتك.';
  });
  el('exportBtn').addEventListener('click', function () {
    var data = exportData(state);
    var blob = new Blob([data], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'imtiaz-doctors-backup.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
  el('resetBtn').addEventListener('click', function () {
    if (!askConfirm('متأكد؟ سيتم مسح كل الاتفاقات والبلاغات والتسجيلات في هذه النسخة التجريبية، ولا يمكن التراجع.')) return;
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
    state = createState(); saveState(state);
    renderHome(); renderPatients(); renderAgreements(); renderChatSelect(); renderProfile(); renderAdmin();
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
    migrateState: migrateState,
    blockStatus: blockStatus,
    blockLevelFor: blockLevelFor,
    applyPointsToPatient: applyPointsToPatient,
    refreshPatientBlock: refreshPatientBlock,
    isPatientBlocked: isPatientBlocked,
    refreshDoctorBlock: refreshDoctorBlock,
    isDoctorBlocked: isDoctorBlocked,
    daysUntilExam: daysUntilExam,
    remindersFor: remindersFor,
    buildReminders: buildReminders,
    sendDueReminders: sendDueReminders,
    patientConfirmAttendance: patientConfirmAttendance,
    filterPatients: filterPatients,
    findPatient: findPatient,
    suggestedMatches: suggestedMatches,
    findReplacement: findReplacement,
    saveExam: saveExam,
    saveDoctorProfile: saveDoctorProfile,
    bookPatient: bookPatient,
    confirmAgreement: confirmAgreement,
    cancelAgreement: cancelAgreement,
    updateAgreementMeeting: updateAgreementMeeting,
    confirmAttendance: confirmAttendance,
    rateAgreement: rateAgreement,
    patientRateDoctor: patientRateDoctor,
    sendChatMessage: sendChatMessage,
    patientAutoReply: patientAutoReply,
    reportViolation: reportViolation,
    reviewReport: reviewReport,
    respondToReport: respondToReport,
    reportDoctor: reportDoctor,
    reviewDoctorReport: reviewDoctorReport,
    respondToDoctorReport: respondToDoctorReport,
    liftBlock: liftBlock,
    suspendPatient: suspendPatient,
    unsuspendPatient: unsuspendPatient,
    verifyDoctor: verifyDoctor,
    unverifyDoctor: unverifyDoctor,
    registerVolunteer: registerVolunteer,
    exportData: exportData,
    maskPhone: maskPhone,
    validEgyptPhone: validEgyptPhone,
    /* Firebase — ربط السحابة (دوال نقية قابلة للاختبار + الأوركسترا) */
    FIREBASE_CONFIG: FIREBASE_CONFIG,
    firebaseAuthErrorMessage: firebaseAuthErrorMessage,
    msgDocId: msgDocId,
    doctorDocForFirestore: doctorDocForFirestore,
    patientDocForFirestore: patientDocForFirestore,
    patientProfileDocForFirestore: patientProfileDocForFirestore,
    agreementDocForFirestore: agreementDocForFirestore,
    messageDocForFirestore: messageDocForFirestore,
    reportDocForFirestore: reportDocForFirestore,
    ratingDocForFirestore: ratingDocForFirestore,
    mergeRemoteDoctor: mergeRemoteDoctor,
    mergeRemotePatient: mergeRemotePatient,
    mergeRemotePatientProfile: mergeRemotePatientProfile,
    mergeRemoteAgreement: mergeRemoteAgreement,
    mergeRemoteMessages: mergeRemoteMessages,
    mergeRemoteReport: mergeRemoteReport,
    normalizeRemoteDoc: normalizeRemoteDoc,
    isSeedPatientId: isSeedPatientId,
    handleAuthUser: handleAuthUser,
    signUpWithFirebase: signUpWithFirebase,
    signInWithFirebase: signInWithFirebase,
    signOutFirebase: signOutFirebase,
    syncAllToFirestore: syncAllToFirestore,
    loadRemoteData: loadRemoteData,
    subscribeFirestore: subscribeFirestore,
    stopFirestoreSubscriptions: stopFirestoreSubscriptions,
    getAuthUser: function () { return authUser; },
    getAuthRole: function () { return authRole; },
    getFbSyncStatus: function () { return fbSyncStatus; },
    VIOLATIONS: VIOLATIONS,
    DOCTOR_VIOLATIONS: DOCTOR_VIOLATIONS,
    STAGES: STAGES,
    STORAGE_KEY: STORAGE_KEY,
    SCHEMA_VERSION: SCHEMA_VERSION
  };
}
