import { readFileSync } from 'node:fs';
import { deaccent } from './text.js';

const index = JSON.parse(readFileSync(new URL('../data/crat/liens.json', import.meta.url), 'utf8'));
const parCode = new Map(index.flatMap(page => page.codes.map(code => [code, page])));
const themes = [
  { cle: 'grossesse', libelle: 'Grossesse', motif: /\b(?:grossesses?|enceintes?|trimestres?|teratogenes?|malformations?)\b/ },
  { cle: 'allaitement', libelle: 'Allaitement', motif: /\b(?:allaitements?|allaiter|allaite|allaitantes?|lait maternel)\b/ },
];

// Même motif pour le filtre de la fiche et les recherches ciblées.
function renvois(pages, sujets) {
  return [...pages].map(page => ({
    nom: page.nom,
    liens: sujets.filter(sujet => page[sujet.cle]).map(({ cle, libelle, motif }) => ({
      url: page[cle], libelle, motif: motif.source,
    })),
  })).filter(ligne => ligne.liens.length);
}

// La BDPM fournit parfois le sel (SA) et la fraction thérapeutique (FT).
// Les deux peuvent mener à la même page, affichée une seule fois.
function pagesDe({ composition, voies_administration: voies }) {
  const pages = new Set();
  for (const [code, dose] of composition ?? []) {
    if (code === '52476' && (!/^30\s*mg$/i.test(dose) || voies !== 'orale')) continue;
    const page = parCode.get(code);
    if (page) pages.add(page);
  }
  return pages;
}

export function cratProduit(produit) {
  return renvois(pagesDe(produit), themes);
}

export async function cratRecherche(pool, recherche, cis) {
  const texte = deaccent(recherche).toLowerCase().replace(/\s+/g, ' ');
  const sujets = themes.filter(({ motif }) => motif.test(texte));
  if (!sujets.length || !cis.length) return [];

  // Ne jamais attribuer à toute une gamme le lien d'une seule spécialité.
  const { rows } = await pool.query(`
    SELECT m.voies_administration,
           json_agg(json_build_array(c.code_substance, c.dosage_substance) ORDER BY c.code_substance) AS composition
    FROM dbpm.cis_bdpm m
    LEFT JOIN dbpm.cis_compo_bdpm c ON c.code_cis = m.code_cis AND c.nature_composant IN ('SA', 'FT')
    WHERE m.code_cis = ANY($1)
    GROUP BY m.code_cis, m.voies_administration`, [cis]);
  if (rows.length !== new Set(cis).size) return [];
  const communes = rows.map(pagesDe).reduce((a, b) => a.intersection(b));
  return renvois(communes, sujets);
}
