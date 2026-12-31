import { getDocuments, withSections } from './documents.js';
import { lireSections } from './sections.js';
import { getSecabilite, getAdministration, secabiliteDesRubriques, lireAdministration } from './galenique.js';
import { getComptoir, lireComptoir } from './comptoir.js';
import { getExcipients, lireExcipients } from './excipients.js';

// Même sélection que DISTINCT ON (numero) : hors notice, priorité au RCP,
// puis à la première position. Conserver les ancres de la source retenue.
export function conseilsDe(lignes, produit) {
  const sources = new Map();
  for (const ligne of lignes) {
    if (ligne.document_type === 'notice') continue;
    const avant = sources.get(ligne.numero);
    if (avant) {
      const prioritaire = ligne.document_type === 'rcp';
      const memePriorite = prioritaire === (avant.document_type === 'rcp');
      if (memePriorite ? avant.position <= ligne.position : !prioritaire) continue;
    }
    sources.set(ligne.numero, {
      ...ligne, ancre: ligne.document_type + '-' + ligne.position,
    });
  }
  const texte = numero => sources.get(numero)?.texte ?? null;
  return {
    secabilite: secabiliteDesRubriques([...sources.values()], produit.denomination_medicament),
    excipients: lireExcipients(texte('2'), texte('6.1')),
    administration: lireAdministration(['4.2', '6.6'].filter(numero => sources.has(numero)).map(texte)),
    comptoir: lireComptoir(sources, produit.forme_pharmaceutique),
  };
}

// Si le chargement complet échoue, les lectures ciblées restent indépendantes.
// Une indisponibilité ne doit notamment jamais devenir une absence d'excipient.
async function conseilsDeRepli(pool, cis, produit) {
  const [secabilite, excipients, administration, comptoir] = await Promise.all([
    getSecabilite(pool, cis, produit.denomination_medicament).catch(() => null),
    getExcipients(pool, cis).catch(() => null),
    getAdministration(pool, cis).catch(() => []),
    getComptoir(pool, cis, produit.forme_pharmaceutique).catch(() => null),
  ]);
  return { secabilite, excipients, administration, comptoir };
}

export async function dossier(pool, cis, produit) {
  const { decoupe, lignes } = await lireSections(pool, cis).catch(err => {
    console.error('[rubriques] indisponibles pour', cis, err.message);
    return { decoupe: new Map(), lignes: null };
  });
  const bruts = await getDocuments(pool, cis, [...decoupe.keys()]).catch(err => {
    console.error('[documents] indisponibles pour', cis, err.message);
    return [];
  });
  // La référence nationale d'une importation fournit seulement la lecture.
  const documents = withSections(bruts, decoupe);
  if (!produit) return { documents };
  if (lignes) {
    try {
      return { documents, ...conseilsDe(lignes, produit) };
    } catch (err) {
      console.error('[conseils] lecture groupée indisponible pour', cis, err.message);
    }
  }
  return { documents, ...await conseilsDeRepli(pool, cis, produit) };
}
