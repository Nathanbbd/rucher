// Rails 33 · notifications sur le téléphone (Edge Function Supabase « rails-push »)
// Appelée chaque minute par pg_cron : envoie une notification quand un chantier ou une recherche se termine.
// Appelée avec ?pub=1 par le jeu : renvoie la clé publique pour s'abonner.
// Les clés VAPID sont créées toutes seules au premier appel et rangées dans rails_push_cle (inaccessible au jeu).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Content-Type": "application/json" };
const CITY: Record<string, [string, string]> = {"lil": ["Lille", "ne"], "dun": ["Dunkerque", "ne"], "ami": ["Amiens", "ne"], "rei": ["Reims", "ne"], "met": ["Metz", "ne"], "nan": ["Nancy", "ne"], "str": ["Strasbourg", "ne"], "mul": ["Mulhouse", "ne"], "bes": ["Besançon", "ne"], "dij": ["Dijon", "ne"], "bre": ["Brest", "ou"], "ren": ["Rennes", "ou"], "cae": ["Caen", "ou"], "hav": ["Le Havre", "ou"], "man": ["Le Mans", "ou"], "nts": ["Nantes", "ou"], "tou": ["Tours", "ou"], "roc": ["La Rochelle", "ou"], "bdx": ["Bordeaux", "ou"], "lim": ["Limoges", "ou"], "lyo": ["Lyon", "se"], "ste": ["Saint-Étienne", "se"], "gre": ["Grenoble", "se"], "cle": ["Clermont", "se"], "mar": ["Marseille", "se"], "nic": ["Nice", "se"], "mon": ["Montpellier", "se"], "nim": ["Nîmes", "se"], "tls": ["Toulouse", "se"], "per": ["Perpignan", "se"], "par": ["Paris", "px"], "rou": ["Rouen", "ou"], "tro": ["Troyes", "ne"], "val": ["Valence", "se"]};
const WHO: Record<string, string> = { ne: "nath", ou: "nico", se: "lulu" };
const LV = ["", "voie unique", "voie double", "voie électrifiée", "grande vitesse"];
const RCH: Record<string, string> = { sig: "Signalisation automatique", wag: "Wagons longs", load: "Quais de chargement rapide", eco: "Chaudières économes",
  "l-se": "LGV Sud-Est", "l-med": "LGV Méditerranée", "l-est": "LGV Est", "l-nord": "LGV Nord", "l-atl": "LGV Atlantique", "l-bre": "LGV Bretagne",
  "c-rou": "Ville de Rouen", "c-tro": "Ville de Troyes", "c-val": "Ville de Valence" };

async function keys() {
  let { data } = await sb.from("rails_push_cle").select("*").eq("id", 1).maybeSingle();
  if (!data) {
    const k = webpush.generateVAPIDKeys();
    await sb.from("rails_push_cle").upsert({ id: 1, pub: k.publicKey, priv: k.privateKey }, { onConflict: "id", ignoreDuplicates: true });
    ({ data } = await sb.from("rails_push_cle").select("*").eq("id", 1).single());
  }
  return data!;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const k = await keys();
  if (new URL(req.url).searchParams.get("pub")) return new Response(JSON.stringify({ pub: k.pub }), { headers: CORS });
  webpush.setVapidDetails("https://nathanbbd.github.io/rucher/rails/", k.pub, k.priv);

  // chantiers et recherches terminés dans les 15 dernières minutes
  const now = new Date(), since = new Date(now.getTime() - 15 * 60e3);
  const { data: rows } = await sb.from("rails_voies").select("*").gte("fin", since.toISOString()).lte("fin", now.toISOString());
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

  const { data: done } = await sb.from("rails_push_envoye").select("id").in("id", ev.map((e) => e.key));
  const seen = new Set((done || []).map((d) => d.id));
  const todo = ev.filter((e) => !seen.has(e.key));
  if (!todo.length) return new Response(JSON.stringify({ sent: 0 }), { headers: CORS });
  await sb.from("rails_push_envoye").upsert(todo.map((e) => ({ id: e.key })), { onConflict: "id", ignoreDuplicates: true });

  const { data: subs } = await sb.from("rails_push").select("*");
  let sent = 0;
  for (const e of todo) {
    for (const s of (subs || []).filter((x) => e.to.includes(x.joueur))) {
      try {
        await webpush.sendNotification(s.sub, JSON.stringify({ title: e.title, body: e.body, url: "./rails/" }));
        sent++;
      } catch (err) {
        const c = (err as { statusCode?: number }).statusCode;
        if (c === 404 || c === 410) await sb.from("rails_push").delete().eq("endpoint", s.endpoint);
      }
    }
  }
  return new Response(JSON.stringify({ sent }), { headers: CORS });
});
