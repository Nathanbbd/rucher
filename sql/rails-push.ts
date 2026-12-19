// Rails 33 · notifications sur le téléphone (Edge Function Supabase « rails-push »)
// Appelée chaque minute par pg_cron : envoie une notification quand un chantier ou une recherche se termine.
// Appelée avec ?pub=1 par le jeu : renvoie la clé publique pour s'abonner.
// Aucune bibliothèque : chiffrement et signature avec WebCrypto. Les clés VAPID sont créées toutes seules au premier appel et rangées dans rails_push_cle (inaccessible au jeu).

// ---- Web Push sans dépendance (WebCrypto) : VAPID (RFC 8292) + chiffrement aes128gcm (RFC 8291)
const enc = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), (c) => c.charCodeAt(0));
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
async function newVapid() {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = b64u(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
  const priv = JSON.stringify(await crypto.subtle.exportKey("jwk", kp.privateKey));
  return { pub, priv };
}
async function vapidAuth(endpoint: string, pub: string, priv: string, subject: string) {
  const key = await crypto.subtle.importKey("jwk", JSON.parse(priv), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head + "." + body)));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${pub}`;
}
async function encrypt(p256dh: string, auth: string, payload: string) {
  const ua = unb64u(p256dh), secret = unb64u(auth);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const as = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(secret, shared, cat(enc.encode("WebPush: info\0"), ua, as), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const k = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, k, cat(enc.encode(payload), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]);
  return cat(salt, rs, new Uint8Array([as.length]), as, ct);
}
async function sendPush(sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string, pub: string, priv: string, subject: string) {
  const body = await encrypt(sub.keys.p256dh, sub.keys.auth, payload);
  return fetch(sub.endpoint, { method: "POST", body, headers: {
    "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: "normal",
    Authorization: await vapidAuth(sub.endpoint, pub, priv, subject) } });
}

// accès à la base avec la clé secrète du projet (nouvelle clé sb_secret_… ou ancienne clé service_role)
const URLB = Deno.env.get("SUPABASE_URL")! + "/rest/v1/";
const SKEY = (() => { try { const j = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"); const v = j.default || Object.values(j)[0]; if (v) return String(v); } catch (_) { /* rien */ } return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || ""; })();
async function db(path: string, opt: { method?: string; body?: unknown; prefer?: string } = {}) {
  const h: Record<string, string> = { apikey: SKEY, "Content-Type": "application/json", Prefer: opt.prefer || "return=representation" };
  if (!SKEY.startsWith("sb_")) h.Authorization = "Bearer " + SKEY;
  const r = await fetch(URLB + path, { method: opt.method || "GET", headers: h, body: opt.body === undefined ? undefined : JSON.stringify(opt.body) });
  const t = await r.text();
  if (!r.ok) throw new Error("base " + r.status + " sur " + path.split("?")[0] + " : " + t.slice(0, 200) + (SKEY ? "" : " (aucune clé secrète trouvée)"));
  return t ? JSON.parse(t) : null;
}
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Content-Type": "application/json" };
const CITY: Record<string, [string, string]> = {"lil": ["Lille", "ne"], "dun": ["Dunkerque", "ne"], "ami": ["Amiens", "ne"], "rei": ["Reims", "ne"], "met": ["Metz", "ne"], "nan": ["Nancy", "ne"], "str": ["Strasbourg", "ne"], "mul": ["Mulhouse", "ne"], "bes": ["Besançon", "ne"], "dij": ["Dijon", "ne"], "bre": ["Brest", "ou"], "ren": ["Rennes", "ou"], "cae": ["Caen", "ou"], "hav": ["Le Havre", "ou"], "man": ["Le Mans", "ou"], "nts": ["Nantes", "ou"], "tou": ["Tours", "ou"], "roc": ["La Rochelle", "ou"], "bdx": ["Bordeaux", "ou"], "lim": ["Limoges", "ou"], "lyo": ["Lyon", "se"], "ste": ["Saint-Étienne", "se"], "gre": ["Grenoble", "se"], "cle": ["Clermont", "se"], "mar": ["Marseille", "se"], "nic": ["Nice", "se"], "mon": ["Montpellier", "se"], "nim": ["Nîmes", "se"], "tls": ["Toulouse", "se"], "per": ["Perpignan", "se"], "par": ["Paris", "px"], "rou": ["Rouen", "ou"], "tro": ["Troyes", "ne"], "val": ["Valence", "se"]};
const WHO: Record<string, string> = { ne: "nath", ou: "nico", se: "lulu" };
const LV = ["", "voie unique", "voie double", "voie électrifiée", "grande vitesse"];
const RCH: Record<string, string> = { sig: "Signalisation automatique", wag: "Wagons longs", load: "Quais de chargement rapide", eco: "Chaudières économes",
  "l-se": "LGV Sud-Est", "l-med": "LGV Méditerranée", "l-est": "LGV Est", "l-nord": "LGV Nord", "l-atl": "LGV Atlantique", "l-bre": "LGV Bretagne",
  "c-rou": "Ville de Rouen", "c-tro": "Ville de Troyes", "c-val": "Ville de Valence" };

async function keys() {
  let row = (await db("rails_push_cle?id=eq.1&select=*"))[0];
  let ok = false;
  try { ok = !!row && !!JSON.parse(row.priv).d; } catch (_) { ok = false; }
  if (!ok) {
    const k = await newVapid();
    await db("rails_push_cle?on_conflict=id", { method: "POST", prefer: "resolution=merge-duplicates,return=minimal", body: { id: 1, pub: k.pub, priv: k.priv } });
    row = (await db("rails_push_cle?id=eq.1&select=*"))[0];
  }
  if (!row) throw new Error("clés introuvables après création");
  return row as { pub: string; priv: string };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
  const k = await keys();
  if (new URL(req.url).searchParams.get("pub")) return new Response(JSON.stringify({ pub: k.pub }), { headers: CORS });
  const SUBJ = "https://nathanbbd.github.io/rucher/rails/";

  // chantiers et recherches terminés dans les 15 dernières minutes
  const now = new Date(), since = new Date(now.getTime() - 15 * 60e3);
  const rows = await db("rails_voies?select=*&fin=gte." + encodeURIComponent(since.toISOString()) + "&fin=lte." + encodeURIComponent(now.toISOString()));
  const ev: { key: string; to: string[]; title: string; body: string }[] = [];
  for (const r of rows || []) {
    const key = r.id + "|" + r.fin;
    if (r.id.startsWith("rch:")) {
      ev.push({ key, to: ["nath", "nico", "lulu"], title: "🔬 Recherche terminée", body: (RCH[r.id.slice(4)] || r.id.slice(4)) + " est disponible pour vous trois !" });
    } else if (r.id.includes("@")) {
      const [eid, reg] = r.id.split("@"), [a, b] = eid.split("-");
      const A = CITY[a], B = CITY[b];
      if (!A || !B) continue;
      const regs = [...new Set([A[1], B[1]].filter((x) => x !== "px"))];
      const owner = WHO[reg], lvl = LV[+r.cible] || "nouveau niveau";
      ev.push({ key, to: [owner], title: "🛤️ Chantier terminé", body: `${A[0]} – ${B[0]} : ta voie est passée en ${lvl}.` });
      for (const o of regs.filter((x) => x !== reg)) {
        ev.push({ key: key + "|" + o, to: [WHO[o]], title: "🛤️ Chantier terminé chez un cousin",
          body: `${A[0]} – ${B[0]} : la moitié de ${owner[0].toUpperCase() + owner.slice(1)} est en ${lvl}. À toi de faire la tienne si ce n'est pas déjà fait !` });
      }
    }
  }
  if (!ev.length) return new Response(JSON.stringify({ sent: 0 }), { headers: CORS });

  const done = await db("rails_push_envoye?select=id&id=in." + encodeURIComponent("(" + ev.map((e) => '"' + e.key.replace(/"/g, "") + '"').join(",") + ")"));
  const seen = new Set((done || []).map((d: { id: string }) => d.id));
  const todo = ev.filter((e) => !seen.has(e.key));
  if (!todo.length) return new Response(JSON.stringify({ sent: 0 }), { headers: CORS });
  const fresh = await db("rails_push_envoye?on_conflict=id&select=id", { method: "POST", prefer: "resolution=ignore-duplicates,return=representation", body: todo.map((e) => ({ id: e.key })) });
  const mine = new Set((fresh || []).map((d: { id: string }) => d.id));

  const subs = await db("rails_push?select=*");
  let sent = 0;
  for (const e of todo.filter((x) => mine.has(x.key))) {
    for (const s of (subs || []).filter((x: { joueur: string }) => e.to.includes(x.joueur))) {
      try {
        const r = await sendPush(s.sub, JSON.stringify({ title: e.title, body: e.body, url: "./rails/" }), k.pub, k.priv, SUBJ);
        if (r.status === 404 || r.status === 410) await db("rails_push?endpoint=eq." + encodeURIComponent(s.endpoint), { method: "DELETE", prefer: "return=minimal" });
        else if (r.status < 300) sent++;
      } catch (_) { /* on réessaiera au prochain chantier */ }
    }
  }
  return new Response(JSON.stringify({ sent }), { headers: CORS });
  } catch (err) {
    return new Response(JSON.stringify({ erreur: String((err as Error)?.message || err) }), { status: 500, headers: CORS });
  }
});
