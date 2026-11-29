/* دكاترة الامتياز — جسر Firebase (ES module)
   يحمّل الـ modular SDK من الـ CDN وينشئ window.ImtiazFirebase اللي
   بيستخدمه app.js. لو الـ CDN مش متاح (أوفلاين) الموديول بيفشل بصمت
   والتطبيق بيكمل في الوضع التجريبي المحلي من غير ما يقع.
   المشروع: imtiaz-doctors — الإعدادات من
   ~/workspace/apps/imtiaz-doctors.firebase-config.json
   ملاحظة: الـ apiKey هنا مفتاح عميل ويب عام (مش سرّي)؛ الحماية الحقيقية
   في firestore.rules، مش في إخفاء المفتاح. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  doc,
  collection,
  query,
  where,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

var FIREBASE_CONFIG = {
  apiKey: 'AIzaSyA4k4BzfeWX6tA6PnkWJACZ0idkLVZOVVg',
  authDomain: 'imtiaz-doctors.firebaseapp.com',
  projectId: 'imtiaz-doctors',
  storageBucket: 'imtiaz-doctors.firebasestorage.app',
  messagingSenderId: '1019558729391',
  appId: '1:1019558729391:web:7c33d8607b22d9de98665a'
};

function publicUser(u) {
  return u ? { uid: u.uid, email: u.email || '' } : null;
}

function errResult(e) {
  return { ok: false, code: (e && e.code) || 'unknown', message: (e && e.message) || String(e) };
}

try {
  var app = initializeApp(FIREBASE_CONFIG);
  var auth = getAuth(app);
  var db;
  try {
    /* تخزين محلي دائم: التطبيق يشتغل أوفلاين ويزامن لما النت يرجع. */
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    });
  } catch (e) {
    db = getFirestore(app);
  }

  window.ImtiazFirebase = {
    available: true,
    projectId: FIREBASE_CONFIG.projectId,
    currentUser: function () { return publicUser(auth.currentUser); },
    onAuth: function (cb) {
      return onAuthStateChanged(auth, function (u) { cb(publicUser(u)); });
    },
    signUp: async function (email, password) {
      try {
        var c = await createUserWithEmailAndPassword(auth, email, password);
        return { ok: true, user: publicUser(c.user) };
      } catch (e) { return errResult(e); }
    },
    signIn: async function (email, password) {
      try {
        var c = await signInWithEmailAndPassword(auth, email, password);
        return { ok: true, user: publicUser(c.user) };
      } catch (e) { return errResult(e); }
    },
    signOut: async function () {
      try { await signOut(auth); return { ok: true }; } catch (e) { return errResult(e); }
    },
    /* كتابة مستند بمعرّف ثابت (idempotent — آمنة عند إعادة المزامنة). */
    saveDoc: async function (coll, id, data) {
      try {
        var payload = Object.assign({}, data, { updatedAt: serverTimestamp() });
        await setDoc(doc(db, coll, id), payload, { merge: true });
        return { ok: true };
      } catch (e) { return errResult(e); }
    },
    addDocTo: async function (coll, data) {
      try {
        var r = await addDoc(collection(db, coll), Object.assign({}, data, { createdAt: serverTimestamp() }));
        return { ok: true, id: r.id };
      } catch (e) { return errResult(e); }
    },
    getDocOnce: async function (coll, id) {
      try {
        var s = await getDoc(doc(db, coll, id));
        return { ok: true, exists: s.exists(), data: s.exists() ? Object.assign({ id: s.id }, s.data()) : null };
      } catch (e) { return errResult(e); }
    },
    queryDocs: async function (coll, field, op, value) {
      try {
        var q = query(collection(db, coll), where(field, op, value));
        var snap = await getDocs(q);
        return { ok: true, docs: snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }) };
      } catch (e) { return errResult(e); }
    },
    /* اشتراك لحظي: cb(docs, error) — docs مصفوفة مستندات، أو null مع خطأ. */
    subscribe: function (coll, field, op, value, cb) {
      var q = query(collection(db, coll), where(field, op, value));
      return onSnapshot(q,
        function (snap) { cb(snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }), null); },
        function (err) { cb(null, err); });
    },
    subscribeDoc: function (coll, id, cb) {
      return onSnapshot(doc(db, coll, id),
        function (s) { cb(s.exists() ? Object.assign({ id: s.id }, s.data()) : null, null); },
        function (err) { cb(null, err); });
    },
    deleteDoc: async function (coll, id) {
      try { await deleteDoc(doc(db, coll, id)); return { ok: true }; } catch (e) { return errResult(e); }
    }
  };

  window.dispatchEvent(new CustomEvent('imtiaz-firebase-ready'));
} catch (e) {
  /* فشل التهيئة (مثلاً أوفلاين): سيب علامة واضحة وخلّي التطبيق محلي. */
  window.ImtiazFirebase = { available: false, error: String((e && e.message) || e) };
  window.dispatchEvent(new CustomEvent('imtiaz-firebase-ready'));
}
