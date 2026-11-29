/* اختبار دخان لربط Firebase — من غير الوصول لـ Firestore الحقيقي.
   يشغّل: node tests/firebase-smoke.cjs
   - الجزء أ: دوال نقية من www/app.js عبر require (تسلسل/دمج/رسائل خطأ).
   - الجزء ب: app.js كاملاً في vm مع DOM stub وجسر Firebase مزيّف
     (window.ImtiazFirebase) يسجّل المكالمات ويردّ ببيانات وهمية.
   - الجزء ج: فحوصات ثابتة على www/firebase.js وfirestore.rules وindex.html.
   الخروج 0 عند النجاح الكامل، و1 عند أي فشل. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) { pass++; }
  else { fail++; failures.push(name + (extra ? ' — ' + extra : '')); console.log('FAIL: ' + name + (extra ? ' — ' + extra : '')); }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ================= الجزء أ: دوال نقية ================= */
/* ملاحظة: package.json فيه "type": "module"، فـ require() المباشر لـ app.js
   بيحمّله كـ ESM وmodule.exports مبتتنفذش؛ بنحمّله في vm مع module مزيّف
   زي ما المتصفح بيعمل (classic script). */
const appSandbox = { console, setTimeout, clearTimeout, module: { exports: {} } };
vm.createContext(appSandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'www', 'app.js'), 'utf8'), appSandbox, { filename: 'app.js' });
const app = appSandbox.module.exports;
const savedConfig = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'imtiaz-doctors.firebase-config.json'), 'utf8'));
const fbConfig = savedConfig.webApp.firebaseConfig;

check('A1 config: projectId مطابق للمحفوظ', app.FIREBASE_CONFIG.projectId === fbConfig.projectId);
check('A2 config: apiKey مطابق للمحفوظ', app.FIREBASE_CONFIG.apiKey === fbConfig.apiKey);
check('A3 config: appId مطابق للمحفوظ', app.FIREBASE_CONFIG.appId === fbConfig.appId);
check('A4 config: authDomain مطابق للمحفوظ', app.FIREBASE_CONFIG.authDomain === fbConfig.authDomain);

const st = app.createState();
check('A5 createState: authUid null وauthRole doctor وpatientProfile null',
  st.authUid === null && st.authRole === 'doctor' && st.patientProfile === null);
check('A6 createState: 8 حالات بذرة', st.patients.length === 8);

const doc = app.doctorDocForFirestore(st, 'uid1');
check('A7 doctorDoc: فيه uid واسم وبيانات الامتحان',
  doc.uid === 'uid1' && doc.name === 'د. أحمد محمد' && doc.examDate === st.examDate && doc.casesNeeded === 1);

st.authUid = 'uid1';
const vol = app.registerVolunteer(st, { name: 'محمد', phone: '01012345678', diag: 'سكر', area: 'القاهرة', district: 'مدينة نصر', times: 'السبت صباحاً', consent: true });
check('A8 registerVolunteer: نجح وربط ownerUid', vol.ok && vol.patient.ownerUid === 'uid1');
const pDoc = app.patientDocForFirestore(vol.patient);
check('A9 patientDoc: لا يحتوي رقم التليفون أبداً', !('phone' in pDoc) && pDoc.ownerUid === 'uid1' && pDoc.name.indexOf('محمد') !== -1);
check('A10 isSeedPatientId: p1..p8 بذرة، والمتطوع الجديد مش بذرة',
  app.isSeedPatientId('p1') && app.isSeedPatientId('p8') && !app.isSeedPatientId(vol.patient.id));

const book = app.bookPatient(st, 'p1');
check('A11 bookPatient: يربط doctorUid بالاتفاق', book.ok && book.agreement.doctorUid === 'uid1');
const agDoc = app.agreementDocForFirestore(st, book.agreement);
check('A12 agreementDoc: فيه رقم التليفون (للطرفين فقط) وdoctorUid',
  agDoc.patientPhone === '01011112233' && agDoc.doctorUid === 'uid1' && agDoc.stage === 'طلب');

const confirmed = app.confirmAgreement(st, book.agreement.id);
check('A13a confirmAgreement: تأكيد الاتفاق قبل البلاغ', confirmed.ok === true);
const rep = app.reportViolation(st, 'p1', 'no_show', 'لم يحضر', book.agreement.id);
check('A13 reportViolation: البلاغ pending من غير نقاط فورية', rep.ok && rep.report.status === 'pending');
const repDoc = app.reportDocForFirestore(st, rep.report);
check('A14 reportDoc: فيه reporterUid وحالة pending', repDoc.reporterUid === 'uid1' && repDoc.status === 'pending');

const id1 = app.msgDocId('ag1', 0, { from: 'doctor', text: 'أهلاً' });
const id2 = app.msgDocId('ag1', 0, { from: 'doctor', text: 'أهلاً' });
const id3 = app.msgDocId('ag1', 1, { from: 'doctor', text: 'أهلاً' });
check('A15 msgDocId: deterministic — نفس الرسالة نفس المعرّف، والترتيب يغيّره',
  id1 === id2 && id1 !== id3 && id1.indexOf('ag1_0_') === 0);

check('A16 firebaseAuthErrorMessage: ترجمة عربية لخطأ معروف',
  app.firebaseAuthErrorMessage('auth/invalid-credential').indexOf('بيانات الدخول') !== -1);
check('A17 firebaseAuthErrorMessage: خطأ مجهول بيرجع الكود',
  app.firebaseAuthErrorMessage('auth/xyz').indexOf('auth/xyz') !== -1);

const st2 = app.createState();
app.mergeRemoteDoctor(st2, { name: 'د. سارة', verified: true, examDate: '2026-12-10', casesNeeded: 3, points: 0, offences: 0 });
check('A18 mergeRemoteDoctor: طبّق الاسم والتوثيق وتاريخ الامتحان',
  st2.doctor.name === 'د. سارة' && st2.doctor.verified === true && st2.examDate === '2026-12-10' && st2.casesNeeded === 3);

app.mergeRemoteAgreement(st2, { id: 'agX', patientId: 'p9', patientName: 'مريض بعيد', diag: 'قلب', examDate: '2026-12-10', stage: 'تأكيد', stageIndex: 1, created: '2026-11-29', patientPhone: '01099998888', doctorUid: 'uid1', reminders: null });
check('A19 mergeRemoteAgreement: أضاف اتفاقاً بعيداً', st2.agreements.length === 1 && st2.agreements[0].stage === 'تأكيد');
app.mergeRemotePatient(st2, { id: 'p9', name: 'مريض بعيد', diag: 'قلب', area: 'القاهرة', district: 'مدينة نصر', times: '—', commitment: 80, points: 0, offences: 0 });
app.mergeRemoteAgreement(st2, { id: 'agX', patientId: 'p9', patientPhone: '01099998888' });
check('A20 mergeRemoteAgreement: رقم التليفون وصل للمريض المحلي من مستند الاتفاق',
  st2.patients.find((p) => p.id === 'p9').phone === '01099998888');
app.mergeRemoteAgreement(st2, { id: 'agX', stage: 'تذكير', stageIndex: 2 });
check('A21 mergeRemoteAgreement: حدّث مرحلة الاتفاق الموجود',
  st2.agreements[0].stage === 'تذكير' && st2.agreements[0].stageIndex === 2);

app.mergeRemoteMessages(st2, 'agX', [
  { id: 'agX_1_b', from: 'patient', text: 'تمام' },
  { id: 'agX_0_a', from: 'doctor', text: 'أهلاً' }
]);
check('A22 mergeRemoteMessages: رتّب الرسائل حسب الفهرس',
  st2.chats.agX.length === 2 && st2.chats.agX[0].text === 'أهلاً' && st2.chats.agX[1].text === 'تمام');

app.mergeRemoteReport(st2, { id: 'repZ', patientId: 'p1', patientName: 'أ. محمود ع.', agreementId: 'agX', type: 'no_show', label: 'عدم حضور', points: 3, status: 'pending', date: '2026-11-29' });
check('A23 mergeRemoteReport: أضاف بلاغاً بعيداً', st2.reports.length === 1 && st2.reports[0].status === 'pending');
app.mergeRemoteReport(st2, { id: 'repZ', status: 'confirmed', action: 'مؤقت 30 يوم' });
check('A24 mergeRemoteReport: حدّث حالة البلاغ', st2.reports[0].status === 'confirmed');

const st3 = app.createState();
app.mergeRemotePatient(st3, { id: 'pRemote', name: 'متطوع بعيد', diag: 'ضغط', area: 'الجيزة', district: 'الدقي', times: 'الأحد', commitment: 85, points: 0, offences: 0 });
check('A25 mergeRemotePatient: أضاف مريضاً بعيداً من غير تليفون',
  st3.patients.length === 9 && st3.patients[8].id === 'pRemote' && !st3.patients[8].phone);
app.mergeRemotePatient(st3, { id: 'pRemote', baseCommitment: 95, points: 0, offences: 0 });
check('A26 mergeRemotePatient: حدّث المريض الموجود (الالتزام يُعاد حسابه من الأساس)',
  st3.patients[8].baseCommitment === 95 && st3.patients[8].commitment === 95);

const norm = app.normalizeRemoteDoc({ created: { toDate: () => new Date('2026-11-29T10:00:00.000Z') }, text: 'x' });
check('A27 normalizeRemoteDoc: حوّل Timestamp لنص ISO', norm.created === '2026-11-29T10:00:00.000Z' && norm.text === 'x');

const migrated = app.migrateState({ schemaVersion: 2, authUid: 'uid9', authRole: 'patient', agreements: [{ id: 'ag1', patientId: 'p1', doctorUid: 'uid9' }], reports: [{ id: 'rep1', reporterUid: 'uid9' }] });
check('A28 migrateState: حافظ على authUid/authRole وdoctorUid/reporterUid',
  migrated.authUid === 'uid9' && migrated.authRole === 'patient' && migrated.agreements[0].doctorUid === 'uid9' && migrated.reports[0].reporterUid === 'uid9');
check('A29 saveState من غير window/localStorage لا يرمي خطأ', (() => { try { app.saveState(app.createState()); return true; } catch (e) { return false; } })());

/* ================= الجزء ب: DOM stub + جسر مزيّف ================= */
async function runDomPart() {
  const store = {};
  const localStorageStub = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; }
  };

  function makeEl(id) {
    return {
      id: id || '', value: '', textContent: '', innerHTML: '', style: {}, dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      _listeners: {},
      addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); },
      setAttribute() {}, getAttribute() { return null; },
      querySelectorAll() { return []; }, querySelector() { return null; },
      appendChild() {}, click() { (this._listeners.click || []).forEach((f) => f()); },
      files: [], scrollTop: 0, scrollHeight: 0, checked: false
    };
  }
  const elCache = {};
  const documentStub = {
    readyState: 'complete',
    getElementById(id) { if (!elCache[id]) elCache[id] = makeEl(id); return elCache[id]; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    createElement() { return makeEl(''); },
    addEventListener() {}
  };

  const calls = { signUp: [], signIn: [], signOut: 0, saveDoc: [], queryDocs: [], getDocOnce: [], subs: [], unsubscribed: [] };
  const queryHandlers = {};
  const getDocHandlers = {};
  let currentUser = null;
  let authCb = null;
  const fakeBridge = {
    available: true,
    projectId: 'imtiaz-doctors',
    currentUser: () => currentUser,
    onAuth(cb) { authCb = cb; return () => {}; },
    signUp: async (email, password) => { calls.signUp.push({ email }); currentUser = { uid: 'uid1', email }; return { ok: true, user: currentUser }; },
    signIn: async (email, password) => { calls.signIn.push({ email }); currentUser = { uid: 'uid1', email }; return { ok: true, user: currentUser }; },
    signOut: async () => { calls.signOut++; currentUser = null; return { ok: true }; },
    saveDoc: async (coll, id, data) => { calls.saveDoc.push({ coll, id, data }); return { ok: true }; },
    addDocTo: async (coll, data) => ({ ok: true, id: 'new1' }),
    getDocOnce: async (coll, id) => {
      calls.getDocOnce.push({ coll, id });
      if (getDocHandlers[coll]) return getDocHandlers[coll](id);
      return { ok: true, exists: false, data: null };
    },
    queryDocs: async (coll, field, op, value) => {
      calls.queryDocs.push({ coll, field, op, value });
      if (queryHandlers[coll]) return queryHandlers[coll](field, op, value);
      return { ok: true, docs: [] };
    },
    subscribe(coll, field, op, value, cb) {
      calls.subs.push({ coll, field, op, value, cb });
      return () => { calls.unsubscribed.push(coll); };
    }
  };

  const sandbox = {
    console, setTimeout, clearTimeout,
    localStorage: localStorageStub,
    document: documentStub,
    confirm: () => true,
    alert: () => {},
    Blob: class { constructor() {} },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    module: { exports: {} }
  };
  sandbox.window = sandbox;
  sandbox.window.ImtiazFirebase = fakeBridge;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(ROOT, 'www', 'app.js'), 'utf8');
  vm.runInContext(src, sandbox, { filename: 'app.js' });

  check('B1 app.js تحمّل في DOM stub وinit اشتغل من غير خطأ', !!sandbox.module.exports.createState);
  const savedLocal = JSON.parse(localStorageStub.getItem('imtiaz_doctors_v2'));
  check('B2 الوضع المحلي: 8 حالات بذرة ولا اتفاقات قبل الدخول',
    savedLocal.patients.length === 8 && savedLocal.agreements.length === 0);
  check('B3 onAuth اتسجّل عند التهيئة', typeof authCb === 'function');
  check('B4 قبل الدخول: لا مكالمات Firestore', calls.saveDoc.length === 0 && calls.queryDocs.length === 0);

  // تسجيل حساب جديد كدكتور
  const $ = (id) => documentStub.getElementById(id);
  $('authEmail').value = 'doctor@test.com';
  $('authPassword').value = 'secret1';
  $('authName').value = 'د. أحمد محمد';
  $('authRole').value = 'doctor';
  $('authSignUpBtn').click();
  await sleep(300);
  check('B5 الضغط على إنشاء حساب نادى bridge.signUp بالإيميل الصحيح',
    calls.signUp.length === 1 && calls.signUp[0].email === 'doctor@test.com');
  check('B6 بعد إنشاء الحساب: authUser مربوط بالـ uid',
    sandbox.module.exports.getAuthUser() && sandbox.module.exports.getAuthUser().uid === 'uid1');
  check('B7 بعد الدخول: localStorage حفظ authUid', JSON.parse(localStorageStub.getItem('imtiaz_doctors_v2')).authUid === 'uid1');
  check('B8 بعد الدخول: loadRemoteData استعلم عن اتفاقات الدكتور',
    calls.queryDocs.some((q) => q.coll === 'agreements' && q.field === 'doctorUid' && q.value === 'uid1'));
  check('B9 بعد الدخول: اشتراك لحظي على agreements وreports',
    calls.subs.some((s) => s.coll === 'agreements') && calls.subs.some((s) => s.coll === 'reports'));
  await sleep(1100); // مهلة الـ debounce (800ms)
  check('B10 المزامنة الدورية حفظت ملف الدكتور في doctors/uid1',
    calls.saveDoc.some((c) => c.coll === 'doctors' && c.id === 'uid1'));

  // حجز حالة وإرسال رسالة شات — لازم تتزامن
  const bk = sandbox.bookPatient(sandbox.state, 'p1');
  check('B11 bookPatient من داخل الـ vm نجح', bk.ok === true);
  sandbox.saveState(sandbox.state);
  sandbox.state.chats[bk.agreement.id] = [{ from: 'doctor', text: 'أهلاً بحضرتك' }];
  sandbox.saveState(sandbox.state);
  await sleep(1100);
  check('B12 المزامنة حفظت الاتفاق في agreements', calls.saveDoc.some((c) => c.coll === 'agreements' && c.id === bk.agreement.id));
  const msgCall = calls.saveDoc.find((c) => c.coll === 'messages' && c.id.indexOf(bk.agreement.id + '_0_') === 0);
  check('B13 المزامنة حفظت رسالة الشات بمعرّف deterministic', !!msgCall && msgCall.data.text === 'أهلاً بحضرتك');
  check('B14 المزامنة لم ترفع حالات البذرة p1..p8',
    !calls.saveDoc.some((c) => c.coll === 'patients' && /^p[1-8]$/.test(c.id)));

  // اتفاق بعيد يوصل عبر الاشتراك اللحظي
  const agSub = calls.subs.find((s) => s.coll === 'agreements');
  agSub.cb([{ id: 'agRemote', patientId: 'p2', patientName: 'أم أحمد', diag: 'ضغط', examDate: '2026-12-10', stage: 'تأكيد', stageIndex: 1, created: '2026-11-29', doctorUid: 'uid1', reminders: null }], null);
  await sleep(50);
  const afterRemote = JSON.parse(localStorageStub.getItem('imtiaz_doctors_v2'));
  check('B15 الاشتراك اللحظي دمج اتفاقاً بعيداً في الحالة المحلية',
    afterRemote.agreements.some((a) => a.id === 'agRemote' && a.stage === 'تأكيد'));

  // رسائل بعيدة عبر الاشتراك
  sandbox.subscribeFirestore();
  const msgSub = calls.subs.filter((s) => s.coll === 'messages').pop();
  check('B16 اشتراك لحظي على messages بعد وجود اتفاقات', !!msgSub);
  if (msgSub) {
    msgSub.cb([{ id: bk.agreement.id + '_0_x', agreementId: bk.agreement.id, from: 'doctor', text: 'أهلاً بحضرتك' },
      { id: bk.agreement.id + '_1_y', agreementId: bk.agreement.id, from: 'patient', text: 'تمام يا دكتور' }], null);
    await sleep(50);
    const afterMsg = JSON.parse(localStorageStub.getItem('imtiaz_doctors_v2'));
    check('B17 الاشتراك اللحظي دمج رسائل الشات البعيدة',
      afterMsg.chats[bk.agreement.id] && afterMsg.chats[bk.agreement.id].length === 2
      && afterMsg.chats[bk.agreement.id][1].text === 'تمام يا دكتور');
  }

  // تسجيل الخروج: إلغاء الاشتراكات ومسح authUid
  $('authSignOutBtn').click();
  await sleep(200);
  check('B18 تسجيل الخروج نادى bridge.signOut', calls.signOut === 1);
  check('B19 تسجيل الخروج ألغى الاشتراكات', calls.unsubscribed.length >= 2);
  check('B20 بعد الخروج: authUser null وauthUid اتمسح محلياً',
    sandbox.module.exports.getAuthUser() === null
    && JSON.parse(localStorageStub.getItem('imtiaz_doctors_v2')).authUid === null);

  // الجسر غير متاح: الدخول يفشل برسالة عربية والتطبيق يفضل شغالاً
  sandbox.window.ImtiazFirebase = { available: false };
  const off = await sandbox.module.exports.signInWithFirebase('a@b.com', 'secret1');
  check('B21 من غير Firebase: الدخول يفشل برسالة عربية واضحة',
    off.ok === false && off.error.indexOf('Firebase غير متاح') !== -1);
  check('B22 من غير Firebase: البيانات المحلية ما زالت موجودة',
    JSON.parse(localStorageStub.getItem('imtiaz_doctors_v2')).patients.length === 8);
}

/* ================= الجزء ج: فحوصات ثابتة ================= */
function runStaticPart() {
  const fbJs = fs.readFileSync(path.join(ROOT, 'www', 'firebase.js'), 'utf8');
  check('C1 firebase.js: يستورد SDK 13.4.0 من الـ CDN',
    fbJs.indexOf('https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js') !== -1
    && fbJs.indexOf('firebase-auth.js') !== -1 && fbJs.indexOf('firebase-firestore.js') !== -1);
  check('C2 firebase.js: initializeApp + getAuth + onSnapshot + persistentLocalCache',
    fbJs.indexOf('initializeApp') !== -1 && fbJs.indexOf('onAuthStateChanged') !== -1
    && fbJs.indexOf('onSnapshot') !== -1 && fbJs.indexOf('persistentLocalCache') !== -1);
  check('C3 firebase.js: ينشئ window.ImtiazFirebase ويبث imtiaz-firebase-ready',
    fbJs.indexOf('window.ImtiazFirebase') !== -1 && fbJs.indexOf('imtiaz-firebase-ready') !== -1);
  check('C4 firebase.js: فيه إعدادات مشروع imtiaz-doctors', fbJs.indexOf('imtiaz-doctors') !== -1);

  const html = fs.readFileSync(path.join(ROOT, 'www', 'index.html'), 'utf8');
  check('C5 index.html: script module لـ firebase.js قبل app.js',
    html.indexOf('<script type="module" src="firebase.js"></script>') !== -1
    && html.indexOf('firebase.js') < html.indexOf('app.js'));
  ['authEmail', 'authPassword', 'authName', 'authRole', 'authSignUpBtn', 'authSignInBtn', 'authSignOutBtn', 'authStatus', 'authMsg', 'syncStatus']
    .forEach((id) => check('C6 index.html: عنصر المصادقة موجود #' + id, html.indexOf('id="' + id + '"') !== -1));

  const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
  check('C7 firestore.rules: يغطي المجموعات الست',
    ['doctors', 'patients', 'agreements', 'messages', 'reports', 'ratings'].every((c) => rules.indexOf('match /' + c + '/') !== -1));
  check('C8 firestore.rules: البلاغات قراءتها للأدمن فقط',
    /match \/reports\/\{id\}[\s\S]*?allow read: if isAdmin\(\);/.test(rules));
  check('C9 firestore.rules: نموذج الأدمن موثّق (مجموعة admins)',
    rules.indexOf('match /admins/') !== -1 && rules.indexOf('isAdmin()') !== -1);
  check('C10 firestore.rules: الاتفاقات لطرفيها فقط',
    rules.indexOf('doctorUid == request.auth.uid') !== -1 && rules.indexOf('patientUid == request.auth.uid') !== -1);
  check('C11 firestore.rules: البلاغ يحتاج اتفاقاً حقيقياً',
    rules.indexOf('isAgreementParty(request.resource.data.agreementId)') !== -1);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  check('C12 package.json صالح وnpm start ما زال موجوداً', typeof pkg.scripts.start === 'string' && pkg.scripts.start.indexOf('serve www') !== -1);
  const cap = JSON.parse(fs.readFileSync(path.join(ROOT, 'capacitor.config.json'), 'utf8'));
  check('C13 capacitor.config.json صالح', cap.appId === 'com.mohamed.imtiazdoctors');
}

/* ================= التشغيل ================= */
(async () => {
  try { await runDomPart(); } catch (e) { fail++; failures.push('DOM part threw: ' + (e && e.stack || e)); console.log('FAIL: DOM part threw:', e); }
  try { runStaticPart(); } catch (e) { fail++; failures.push('Static part threw: ' + (e && e.message)); console.log('FAIL: Static part threw:', e); }
  console.log('\nFirebase smoke test: ' + pass + ' passed, ' + fail + ' failed, ' + (pass + fail) + ' total');
  if (failures.length) console.log('Failures:\n- ' + failures.join('\n- '));
  process.exit(fail ? 1 : 0);
})();
