// Rails 33 · notifications sur le téléphone (Edge Function Supabase « rails-push »)
// Appelée chaque minute par pg_cron. Appelée avec ?pub=1 par le jeu : renvoie la clé publique pour s'abonner.
// Aucune bibliothèque : chiffrement et signature avec WebCrypto. Les clés VAPID sont créées au premier appel (table rails_push_cle).
// Notifications : nouveau contrat, avancement du contrat, chantier, recherche, incident, attend (un cousin attend ta moitié), contrat, panne, attente, caisse.
// Chaque événement n'est envoyé qu'une fois ; les rappels (panne, attente, attend) au plus une fois par heure, la caisse une fois par jour. Jour et nuit.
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

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Content-Type": "application/json" };
const CITY: Record<string, [string, string]> = {"lil": ["Lille", "ne"], "dun": ["Dunkerque", "ne"], "ami": ["Amiens", "ne"], "rei": ["Reims", "ne"], "met": ["Metz", "ne"], "nan": ["Nancy", "ne"], "str": ["Strasbourg", "ne"], "mul": ["Mulhouse", "ne"], "bes": ["Besançon", "ne"], "dij": ["Dijon", "ne"], "bre": ["Brest", "ou"], "ren": ["Rennes", "ou"], "cae": ["Caen", "ou"], "hav": ["Le Havre", "ou"], "man": ["Le Mans", "ou"], "nts": ["Nantes", "ou"], "tou": ["Tours", "ou"], "roc": ["La Rochelle", "ou"], "bdx": ["Bordeaux", "ou"], "lim": ["Limoges", "ou"], "lyo": ["Lyon", "se"], "ste": ["Saint-Étienne", "se"], "gre": ["Grenoble", "se"], "cle": ["Clermont", "se"], "mar": ["Marseille", "se"], "nic": ["Nice", "se"], "mon": ["Montpellier", "se"], "nim": ["Nîmes", "se"], "tls": ["Toulouse", "se"], "per": ["Perpignan", "se"], "par": ["Paris", "px"], "rou": ["Rouen", "ou"], "tro": ["Troyes", "ne"], "val": ["Valence", "se"]};
const EDGES: string[] = ["ami-dun", "ami-hav", "ami-lil", "ami-par", "ami-rei", "bdx-lim", "bdx-roc", "bdx-tls", "bes-dij", "bes-lyo", "bes-mul", "bes-nan", "bre-cae", "bre-nts", "bre-ren", "cae-hav", "cae-man", "cae-par", "cae-ren", "cle-lim", "cle-lyo", "cle-ste", "dij-lyo", "dij-nan", "dij-par", "dij-tou", "dun-lil", "dun-rei", "gre-lyo", "gre-nic", "gre-nim", "gre-ste", "hav-man", "hav-par", "lil-rei", "lim-roc", "lim-tls", "lim-tou", "lyo-ste", "man-nts", "man-par", "man-ren", "man-tou", "mar-mon", "mar-nic", "mar-nim", "met-nan", "met-rei", "met-str", "mon-nim", "mon-per", "mon-tls", "mul-nan", "mul-str", "nan-str", "nic-nim", "nim-per", "nts-ren", "nts-roc", "nts-tou", "par-rei", "par-tou", "per-tls", "hav-rou", "ami-rou", "par-rou", "cae-rou", "rei-tro", "dij-tro", "par-tro", "nan-tro", "ste-val", "gre-val", "lyo-val", "nim-val", "lyo-par", "lyo-mar", "par-str", "lil-par", "bdx-par", "par-ren"];
const WHO: Record<string, string> = { ne: "nath", ou: "nico", se: "lulu" };
const NAME: Record<string, string> = { nath: "Nath", nico: "Nico", lulu: "Lulu" };
const LV = ["", "voie unique", "voie double", "voie électrifiée", "grande vitesse"];
const INC = [["❄️", "Neige", "trains ralentis pendant 1 h"], ["🌳", "Arbre sur la voie", "voie coupée 30 min"], ["🔥", "Incendie de talus", "voie coupée 45 min"], ["✊", "Grève", "voie coupée 1 h"]];
const GOOD: Record<string, string> = { charbon: "charbon", acier: "acier", bois: "bois", cereales: "céréales", chimie: "chimie", carburant: "carburant" };
const GOWN: Record<string, string> = { charbon: "nath", acier: "nath", bois: "nico", cereales: "nico", chimie: "lulu", carburant: "lulu" };
const RCH: Record<string, [string, number]> = { voy: ["Ouverture du trafic voyageurs", 30000], dup: ["TGV Duplex", 400000], sig: ["Signalisation automatique", 375000], wag: ["Wagons longs", 300000], load: ["Quais de chargement rapide", 250000], eco: ["Chaudières économes", 200000],
  "l-se": ["LGV Sud-Est", 300000], "l-med": ["LGV Méditerranée", 250000], "l-est": ["LGV Est", 300000], "l-nord": ["LGV Nord", 225000], "l-atl": ["LGV Atlantique", 300000], "l-bre": ["LGV Bretagne", 225000],
  "c-rou": ["Ville de Rouen", 500000], "c-tro": ["Ville de Troyes", 500000], "c-val": ["Ville de Valence", 500000] };
const DEF: Record<string, boolean> = { ncontrat: true, cprog: true, chantier: true, recherche: true, incident: true, attend: true, contrat: true, panne: false, attente: false, caisse: false };
const START = Date.parse("2026-12-19T10:30:00Z"); // rien d'avant la mise en service
const fmt = (n: number) => Math.round(n).toLocaleString("fr-FR");
const dur = (s: number) => { const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? h + " h " + String(m).padStart(2, "0") : m + " min"; };
const edgeName = (eid: string) => { const [a, b] = eid.split("-"); return CITY[a] && CITY[b] ? CITY[a][0] + " – " + CITY[b][0] : eid; };
const regsOf = (eid: string) => { const [a, b] = eid.split("-"); return [...new Set([CITY[a]?.[1], CITY[b]?.[1]].filter((x) => x && x !== "px"))] as string[]; };
type Ev = { key: string; to: string; type: string; title: string; body: string };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const k = await keys();
    if (new URL(req.url).searchParams.get("pub")) return new Response(JSON.stringify({ pub: k.pub }), { headers: CORS });
    const nowMs = Date.now(), now = new Date(nowMs);
    const hour = Math.floor(nowMs / 3600e3), day = Math.floor(nowMs / 864e5);
    const since = new Date(Math.max(START, nowMs - 2 * 3600e3)).toISOString();
    const ev: Ev[] = [];

    // chantiers, recherches et incidents qui viennent de se terminer ou de commencer
    const rows = await db("rails_voies?select=*&fin=gte." + encodeURIComponent(since) + "&fin=lte." + encodeURIComponent(now.toISOString()));
    for (const r of rows || []) {
      const key = r.id + "|" + r.fin;
      if (r.id.startsWith("rch:")) {
        const n = RCH[r.id.slice(4)]?.[0] || r.id.slice(4);
        for (const p of ["nath", "nico", "lulu"]) ev.push({ key: key + (p === "nath" ? "" : "|" + p), to: p, type: "recherche", title: "🔬 Recherche terminée", body: n + " est disponible pour vous trois !" });
      } else if (r.id.startsWith("inc:")) {
        if (nowMs - Date.parse(r.fin) > 15 * 60e3) continue; // un incident ne se rattrape pas le matin
        const eid = EDGES[+r.niveau], t = INC[+r.cible];
        if (!eid || !t) continue;
        for (const g of regsOf(eid)) ev.push({ key: r.id + "|" + WHO[g], to: WHO[g], type: "incident", title: t[0] + " " + t[1] + " sur ta voie", body: edgeName(eid) + " : " + t[2] + ". Tu peux réparer depuis le jeu." });
      } else if (r.id.includes("@")) {
        const [eid, reg] = r.id.split("@"), owner = WHO[reg], lvl = LV[+r.cible] || "nouveau niveau";
        if (!owner) continue;
        ev.push({ key, to: owner, type: "chantier", title: "🛤️ Chantier terminé", body: edgeName(eid) + " : ta voie est passée en " + lvl + "." });
        for (const o of regsOf(eid).filter((x) => x !== reg)) ev.push({ key: key + "|" + o, to: WHO[o], type: "chantier", title: "🛤️ Chantier terminé chez un cousin",
          body: edgeName(eid) + " : la moitié de " + NAME[owner] + " est en " + lvl + ". À toi de faire la tienne si ce n'est pas déjà fait !" });
      }
    }

    // un cousin attend ta moitié de voie (bouton « Relancer »)
    const fil = await db("rails_fil?select=id,joueur,message,quand&quand=gte." + encodeURIComponent(new Date(nowMs - 15 * 60e3).toISOString()) + "&message=like.*attend%20la%20part%20de*");
    for (const f of fil || []) {
      const m = String(f.message).match(/attend la part de (Nath|Nico|Lulu) sur (.+?) 🙏/);
      if (!m) continue;
      const to = m[1].toLowerCase();
      ev.push({ key: "attend|" + to + "|" + m[2] + "|" + hour, to, type: "attend", title: "🤝 " + (NAME[f.joueur] || f.joueur) + " attend ta moitié de voie", body: m[2] + " : améliore ta moitié pour qu'elle passe au même niveau que la sienne." });
    }

    // état de la caisse, contrat national, gare
    const res = await db("rails_reserve?select=id,qte&or=(id.eq.caisse,id.eq.gare,id.like.k*)");
    const R: Record<string, number> = {};
    for (const x of res || []) R[x.id] = +x.qte;
    const KP = 6 * 3600e3, P = Math.floor(nowMs / KP), left = (P + 1) * KP - nowMs;
    {
      // nouveau contrat national : prévenir chacun au début de la fenêtre de 6 h
      const h0 = Math.imul(P, 2654435761) >>> 0;
      const gs = [["charbon", "acier"][h0 & 1], ["bois", "cereales"][(h0 >> 1) & 1], ["chimie", "carburant"][(h0 >> 2) & 1]];
      const fin = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(new Date((P + 1) * KP));
      if (nowMs - P * KP < 2 * 3600e3) for (const p of ["nath", "nico", "lulu"]) {
        const mine = gs.find((g) => GOWN[g] === p);
        ev.push({ key: "ncontrat|" + P + "|" + p, to: p, type: "ncontrat", title: "🏆 Nouveau contrat national",
          body: "Livrez à Paris 1 500 t de " + gs.map((g) => GOOD[g]).join(", ") + " avant " + fin + "." + (mine ? " Ta part : " + GOOD[mine] + "." : "") });
      }
    }
    {
      // avancement du contrat : une part remplie, ou le contrat entier
      const h1 = Math.imul(P, 2654435761) >>> 0;
      const gs = [["charbon", "acier"][h1 & 1], ["bois", "cereales"][(h1 >> 1) & 1], ["chimie", "carburant"][(h1 >> 2) & 1]];
      const q = (g: string) => R["k" + P + ":" + g] || 0, full = gs.filter((g) => q(g) >= 1500), rest = gs.filter((g) => q(g) < 1500);
      const reste = rest.map((g) => NAME[GOWN[g]] + " " + fmt(1500 - q(g)) + " t de " + GOOD[g]).join(", ");
      if (!rest.length) {
        for (const p of ["nath", "nico", "lulu"]) ev.push({ key: "cfull|" + P + "|" + p, to: p, type: "cprog", title: "🏆 Contrat national rempli !",
          body: "Bravo à vous trois : la récompense (20 000 € + 10 min de gains) arrive à ta prochaine ouverture du jeu." });
      } else for (const g of full) {
        const who = GOWN[g];
        for (const p of ["nath", "nico", "lulu"].filter((x) => x !== who)) {
          const mine = rest.find((x) => GOWN[x] === p);
          ev.push({ key: "cpart|" + P + "|" + g + "|" + p, to: p, type: "cprog", title: "✅ " + NAME[who] + " a rempli sa part du contrat",
            body: (mine ? "Il te reste " + fmt(1500 - q(mine)) + " t de " + GOOD[mine] + " à livrer à Paris. " : "") + "Encore à faire : " + reste + ". Fin dans " + dur(left / 1000) + "." });
        }
      }
    }
    if (left > 0 && left <= 2 * 3600e3) {
      const h = Math.imul(P, 2654435761) >>> 0;
      for (const g of [["charbon", "acier"][h & 1], ["bois", "cereales"][(h >> 1) & 1], ["chimie", "carburant"][(h >> 2) & 1]]) {
        const got = R["k" + P + ":" + g] || 0;
        if (got < 1500) ev.push({ key: "contrat|" + P + "|" + g, to: GOWN[g], type: "contrat", title: "🏆 Contrat national en danger", body: "Il manque " + fmt(1500 - got) + " t de " + GOOD[g] + " à Paris, fin dans " + dur(left / 1000) + "." });
      }
    }
    const gare = R.gare || 0, caisse = R.caisse || 0, gareCost = 20000 * 2.5 ** gare;
    const all = await db("rails_voies?select=id,fin&id=like.rch*");
    const running = (all || []).some((x: { fin: string }) => Date.parse(x.fin) > nowMs);
    const doneR = new Set((all || []).map((x: { id: string }) => x.id.slice(4)));
    const cheapest = Math.min(...Object.entries(RCH).filter(([id]) => !doneR.has(id)).map(([, v]) => v[1]));
    const can = caisse >= gareCost ? "agrandir la gare de Paris (niveau " + (gare + 1) + ")" : !running && caisse >= cheapest ? "lancer une recherche" : "";
    if (can) for (const p of ["nath", "nico", "lulu"]) ev.push({ key: "caisse|" + p + "|" + gare + "|" + day, to: p, type: "caisse", title: "🏦 La caisse est pleine", body: "Avec " + fmt(caisse) + " €, vous pouvez " + can + "." });

    // pannes et lignes en attente, d'après l'état envoyé par chaque jeu
    const pl = await db("rails_joueurs?select=id,notifs,alertes");
    const pref: Record<string, Record<string, boolean>> = {};
    for (const p of pl || []) {
      pref[p.id] = p.notifs || {};
      const a = p.alertes || {};
      if (a.pannes > 0) ev.push({ key: "panne|" + p.id + "|" + hour, to: p.id, type: "panne", title: "🔧 Loco en panne", body: a.pannes + " loco" + (a.pannes > 1 ? "s sont" : " est") + " en panne : ses lignes sont arrêtées jusqu'à la révision." });
      if (a.attente > 0) ev.push({ key: "attente|" + p.id + "|" + hour, to: p.id, type: "attente", title: "⏸ Lignes en attente", body: a.attente + " ligne" + (a.attente > 1 ? "s attendent" : " attend") + " une place : un tronçon est plein." });
    }
    const wants = (e: Ev) => { const v = pref[e.to]?.[e.type]; return v === undefined ? DEF[e.type] : !!v; };
    const cand = ev.filter(wants);
    if (!cand.length) return new Response(JSON.stringify({ sent: 0 }), { headers: CORS });

    // chaque clé n'est envoyée qu'une fois : on n'envoie que ce que la base vient vraiment d'enregistrer
    const done = await db("rails_push_envoye?select=id&id=in." + encodeURIComponent("(" + cand.map((e) => '"' + e.key.replace(/"/g, "") + '"').join(",") + ")"));
    const seen = new Set((done || []).map((d: { id: string }) => d.id));
    const todo = cand.filter((e) => !seen.has(e.key));
    if (!todo.length) return new Response(JSON.stringify({ sent: 0 }), { headers: CORS });
    const fresh = await db("rails_push_envoye?on_conflict=id&select=id", { method: "POST", prefer: "resolution=ignore-duplicates,return=representation", body: todo.map((e) => ({ id: e.key })) });
    const ok = new Set((fresh || []).map((d: { id: string }) => d.id));

    // une notification par joueur et par type (plusieurs événements sont regroupés)
    const groups: Record<string, Ev[]> = {};
    for (const e of todo.filter((x) => ok.has(x.key))) (groups[e.to + "|" + e.type] ||= []).push(e);
    const subs = await db("rails_push?select=*");
    let sent = 0;
    for (const g of Object.values(groups)) {
      const title = g.length > 1 ? g[0].title + " (" + g.length + ")" : g[0].title;
      const body = g.length > 1 ? g.map((e) => e.body).join("\n") : g[0].body;
      for (const s of (subs || []).filter((x: { joueur: string }) => x.joueur === g[0].to)) {
        try {
          const r = await sendPush(s.sub, JSON.stringify({ title, body, url: "./rails/" }), k.pub, k.priv, "https://nathanbbd.github.io/rucher/rails/");
          if (r.status === 404 || r.status === 410) await db("rails_push?endpoint=eq." + encodeURIComponent(s.endpoint), { method: "DELETE", prefer: "return=minimal" });
          else if (r.status < 300) sent++;
        } catch (_) { /* on réessaiera au prochain événement */ }
      }
    }
    return new Response(JSON.stringify({ sent }), { headers: CORS });
  } catch (err) {
    return new Response(JSON.stringify({ erreur: String((err as Error)?.message || err) }), { status: 500, headers: CORS });
  }
});
