import { initializeApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
import { getFirestore }  from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";
import { getAuth }       from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";

// JS-layer origin guard — blocks init on any unlisted domain
const ALLOWED = [
  'motopov-6f53d.web.app',
  'motopov-6f53d.firebaseapp.com',
  'localhost',
  '127.0.0.1',
  // add your custom domain here if you get one
];
const _host = window.location.hostname;
if (!ALLOWED.some(a => _host === a || _host.endsWith('.' + a))) {
  console.warn('[MOTO___POV] Firebase blocked — unauthorised origin:', _host);
} else {
  const app = initializeApp({
    apiKey:            'AIzaSyDuA5Q-vCEQd4PW6eziZ-VgKcCGX3ir8NM',
    authDomain:        'motopov-6f53d.firebaseapp.com',
    projectId:         'motopov-6f53d',
    storageBucket:     'motopov-6f53d.firebasestorage.app',
    messagingSenderId: '965221633486',
    appId:             '1:965221633486:web:e07882e74d2b19c39fef9f'
  });
  window.__fb = { db: getFirestore(app), auth: getAuth(app) };
  window.dispatchEvent(new Event('fb-ready'));
}
