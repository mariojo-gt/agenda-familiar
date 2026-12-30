// Agenda Familiar: envía las notificaciones. Lo corre GitHub cada 5 minutos (despertador de cron-job.org).
// Avisa de: actividades nuevas o cambiadas, el recordatorio elegido (5, 10, 15 o 30 min) antes de las que tienen hora,
// y un resumen de lo de mañana a partir de las 7 p.m. (hora de Guatemala).
import admin from "firebase-admin";

const APP_URL = "https://mariojo-gt.github.io/agenda-familiar/";
const OFFSET_H = -6; // Guatemala (UTC-6, sin horario de verano)
const HOUR = 3600e3, DAY = 24 * HOUR;

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
const now = Date.now();

// Fechas en hora local de Guatemala
const local = new Date(now + OFFSET_H * HOUR); // usar getUTC*
const pad = n => String(n).padStart(2, "0");
const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const today = ymd(local), tomorrow = ymd(new Date(local.getTime() + DAY));
const DSHORT = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const MSHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function fmtTime(t) { if (!t) return ""; let [h, m] = t.split(":").map(Number); const ap = h >= 12 ? "p.m." : "a.m."; h = h % 12 || 12; return `${h}:${pad(m)} ${ap}`; }
function fmtDate(s) { const [y, m, d] = s.split("-").map(Number); const dt = new Date(Date.UTC(y, m - 1, d)); return `${DSHORT[dt.getUTCDay()]} ${d} ${MSHORT[m - 1]}`; }
function when(a) {
  if (a.date === today) return "Hoy" + (a.time ? ", " + fmtTime(a.time) : "");
  if (a.date === tomorrow) return "Mañana" + (a.time ? ", " + fmtTime(a.time) : "");
  return fmtDate(a.date) + (a.time ? ", " + fmtTime(a.time) : "");
}
function startMs(a) {
  if (!a.time) return null;
  const [y, m, d] = a.date.split("-").map(Number), [h, mi] = a.time.split(":").map(Number);
  return Date.UTC(y, m - 1, d, h, mi) - OFFSET_H * HOUR;
}

const [actsS, memS, devS, profS, cfgS, estS] = await Promise.all([
  db.collection("actividades").get(),
  db.collection("miembros").get(),
  db.collection("dispositivos").get(),
  db.collection("perfiles").get(),
  db.doc("sistema/config").get(),
  db.doc("sistema/estado").get(),
]);
const cfg = cfgS.data() || {}, estado = estS.data() || {};
const lastRun = estado.lastRun || now; // la primera vez no avisa cambios viejos
const members = new Set(memS.docs.map(d => d.id));
if (cfg.admin) members.add(cfg.admin);
const devices = devS.docs.map(d => ({ token: d.id, ...d.data() })).filter(d => members.has(d.email));
const names = {};
profS.docs.forEach(d => { names[d.id] = (d.data().name || "").trim().split(/\s+/)[0] || "Alguien"; });
const acts = actsS.docs.map(d => ({ id: d.id, ...d.data() })).filter(a => a.date && a.title);
const sees = (a, email) => !Array.isArray(a.para) || a.para.includes("todos") || a.para.includes(email);

const messages = []; // { tokens, title, body, tag }
function queue(a, title, body, skipUid, tag) {
  const tokens = devices.filter(d => sees(a, d.email) && d.uid !== skipUid).map(d => d.token);
  if (tokens.length) messages.push({ tokens, title, body, tag });
}

// 1) Nuevas o cambiadas desde la última vez
for (const a of acts) {
  if (!(a.updatedAt > lastRun) || a.updatedAt > now + 5 * 60e3) continue;
  const isNew = (a.createdAt || 0) > lastRun;
  const actor = isNew ? a.by : a.editedBy;
  if (!actor) continue;
  const who = names[actor] || "Alguien";
  queue(a, isNew ? `${who} agregó una actividad` : `${who} cambió una actividad`, `${a.title} · ${when(a)}`, actor, "c-" + a.id);
}

// 2) Recordatorio antes de la hora (el que eligieron: 5, 10, 15 o 30 min; 15 si no eligieron)
const sentKeys = [];
for (const a of acts) {
  const s = startMs(a);
  if (!s || a.done) continue;
  const left = s - now;
  const mins = [5, 10, 15, 30].includes(a.aviso) ? a.aviso : 15;
  const ANTES = mins * 60e3;
  if (left > ANTES + 60e3 || left < -10 * 60e3) continue; // margen de 1 min por si GitHub arranca un poco antes
  const key = `m${mins}_${a.id}_${a.date}_${a.time.replace(":", "")}`;
  if ((await db.doc("avisos/" + key).get()).exists) continue;
  queue(a, left > 90e3 ? `En ${Math.round(left / 60e3)} min` : "Ya casi", `${a.title} · ${fmtTime(a.time)}`, null, "r-" + a.id);
  sentKeys.push(key);
}

// 3) Resumen de mañana, una vez al día desde las 7 p.m.
let resumen = estado.resumen || "";
if (local.getUTCHours() >= 19 && resumen !== today) {
  const manana = acts.filter(a => !a.done && a.date === tomorrow)
    .sort((x, y) => (x.time || "99") < (y.time || "99") ? -1 : 1);
  if (manana.length) {
    for (const d of devices) {
      const mine = manana.filter(a => sees(a, d.email));
      if (!mine.length) continue;
      const body = mine.map(a => a.title + (a.time ? ` (${fmtTime(a.time)})` : "")).join(" · ");
      messages.push({ tokens: [d.token], title: mine.length === 1 ? "Mañana tienes 1 actividad" : `Mañana tienes ${mine.length} actividades`, body, tag: "resumen-" + tomorrow });
    }
  }
  resumen = today;
}

// Enviar
const bad = new Set();
for (const m of messages) {
  const res = await admin.messaging().sendEachForMulticast({
    tokens: m.tokens,
    notification: { title: m.title, body: m.body },
    webpush: {
      notification: { icon: APP_URL + "icon-192.png", tag: m.tag },
      fcmOptions: { link: APP_URL },
    },
  });
  res.responses.forEach((r, i) => {
    const code = r.error?.code || "";
    if (code.includes("registration-token-not-registered") || code.includes("invalid-registration-token") || code.includes("invalid-argument")) bad.add(m.tokens[i]);
  });
}
console.log(`Avisos enviados: ${messages.length} · teléfonos: ${devices.length}`);

// Guardar estado y limpiar
const batch = db.batch();
sentKeys.forEach(k => batch.set(db.doc("avisos/" + k), { at: now }));
bad.forEach(t => batch.delete(db.doc("dispositivos/" + t)));
batch.set(db.doc("sistema/estado"), { lastRun: now, resumen }, { merge: true });
await batch.commit();
const old = await db.collection("avisos").where("at", "<", now - 14 * DAY).limit(200).get();
if (!old.empty) { const b = db.batch(); old.docs.forEach(d => b.delete(d.ref)); await b.commit(); }
