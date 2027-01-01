// Les deux bases reçoivent la même édition. Une vérification n'est valable
// que si les deux empreintes correspondent encore à la paire publiée.
const JOUR = 86400000;
function echeance(row) {
  if (!row) return 0;
  if (row.erreur === 'Retour manuel') return Infinity;
  if (row.erreur) return Number(row.tentative) + 6 * JOUR;
  if (row.verifie_le && row.empreintes?.rcp === row.rcp && row.notice && row.empreintes.notice === row.notice) {
    return Number(row.verifie_le) + 84 * JOUR;
  }
  return Number(row.parsed_at ?? 0);
}

export function rotation(listes, codes, limite, maintenant = Date.now()) {
  const tous = new Set(codes ?? listes.flatMap(liste => [...liste.keys()]));
  const attente = [];
  for (const cis of tous) {
    const cibles = listes.map(liste => liste.get(cis));
    const dates = cibles.map(echeance);
    const erreur = cibles.some(row => row?.erreur);
    const date = erreur ? Math.max(...cibles.filter(row => row?.erreur).map(echeance)) : Math.min(...dates);
    if (!codes && date > maintenant) continue;
    attente.push({ cis, cibles, date, reprise: erreur || cibles.every((row, i) => row?.verifie_le && dates[i] > Number(row.parsed_at)) });
  }
  if (codes) return { total: attente.length, lot: attente.slice(0, limite) };
  attente.sort((aa, bb) => aa.date - bb.date || aa.cis.localeCompare(bb.cis));
  const places = Math.min(limite, attente.length);
  const prioritaires = attente.filter(item => item.reprise).slice(0, Math.ceil(places / 5));
  const retenus = new Set(prioritaires);
  const reste = attente.filter(item => !retenus.has(item));
  const pdf = item => item.cibles[0]?.source === 'bdpm_pdf';
  const dossiersPdf = reste.filter(pdf);
  const libres = places - retenus.size;
  // Répartir au prorata du retard. À ancienneté comparable, rapprocher
  // les présentations d'une même annexe, sans dépasser le plafond.
  const quota = reste.length ? Math.ceil(libres * dossiersPdf.length / reste.length) : 0;
  const groupes = new Map();
  for (const item of dossiersPdf) {
    const hash = item.cibles[0].rcp;
    if (!groupes.has(hash)) groupes.set(hash, []);
    groupes.get(hash).push(item);
  }
  const lot = [...prioritaires, ...[...groupes.values()].flat().slice(0, quota),
    ...reste.filter(item => !pdf(item)).slice(0, libres - quota)];
  return { total: attente.length, lot };
}

// Cache borné à l'exécution. Toujours relire le lien BDPM de chaque CIS.
// Ne jamais mettre en cache une paire déjà sélectionnée pour un dosage.
export function cachePdf(charger, extraire, plafond = 32 * 1024 * 1024) {
  const textes = new Map();
  const stats = { telecharges: 0, reutilises: 0 };
  let taille = 0;
  async function lire(lien) {
    if (textes.has(lien)) {
      stats.reutilises++;
      return textes.get(lien);
    }
    const pdf = await charger(lien);
    stats.telecharges++;
    const doc = extraire(pdf);
    const poids = doc.texte.length * 2;
    if (poids <= plafond) {
      while (taille + poids > plafond) {
        const premier = textes.keys().next().value;
        taille -= textes.get(premier).texte.length * 2;
        textes.delete(premier);
      }
      textes.set(lien, doc);
      taille += poids;
    }
    return doc;
  }
  return { lire, stats };
}

// Certains anciens noms EMA redirigent vers le nouveau fichier français.
// Ne jamais suivre une redirection de fiche, de domaine ou de langue.
export function redirectionPdf(lien, destination) {
  const origine = new URL(lien);
  const cible = destination && new URL(destination, origine);
  if (!cible || origine.origin !== 'https://www.ema.europa.eu' || cible.origin !== origine.origin
      || cible.username || cible.password || cible.search || cible.hash
      || !/^\/fr\/documents\/product-information\/[a-z0-9-]+_fr\.pdf$/i.test(cible.pathname)) {
    throw new Error('Redirection PDF à vérifier');
  }
  return cible.href;
}
