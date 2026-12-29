/**
 * Biosimilaires : liste ANSM des groupes biologiques similaires (CSP, art.
 * R. 5121-9-1), absente de la BDPM et du Répertoire des génériques. Le fichier
 * data/biosimilaires.json sépare les noms ANSM de l’annexe de substitution.
 * Une spécialité est reconnue au début de sa dénomination, suivi d'une espace,
 * d'une virgule ou de rien (LANTUS ne doit pas reconnaître LANTUSX).
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { lienWeb } from './sanitize.js';
import { deaccent } from './text.js';

const normal = (texte) => deaccent(String(texte ?? '')).toUpperCase().trim();

let liste = null;
export function chargerBiosimilaires(chemin = path.join(ROOT, 'data', 'biosimilaires.json')) {
  const brut = JSON.parse(readFileSync(chemin, 'utf8'));
  liste = {
    source: brut.source,
    substitution: brut.substitution,
    groupes: brut.groupes.map((groupe) => ({
      ...groupe,
      references: groupe.references.map(normal),
      biosimilaires: groupe.biosimilaires.map(normal),
    })),
  };
  liste.references = liste.groupes.flatMap((groupe) => groupe.references);
  liste.biosimilaires = liste.groupes.flatMap((groupe) => groupe.biosimilaires);
  return liste;
}

const lire = () => liste ?? chargerBiosimilaires();

const commencePar = (normalisee, nom) => {
  return normalisee === nom || normalisee.startsWith(`${nom} `) || normalisee.startsWith(`${nom},`);
};

// Présentations explicitement exclues par la liste ANSM du 22 décembre 2026.
function sansBiosimilaire(nom) {
  return /^EYLEA\s+114[.,]3\s*MG\s*\/\s*ML\b/.test(nom)
    || /^TYSABRI\s+150\s*MG\b/.test(nom)
    || /^MABTHERA\s+1\s*[46]00\s*MG\b/.test(nom)
    || /^HERCEPTIN\s+600\s*MG\b/.test(nom);
}

/** @returns {'reference'|'biosimilaire'|null} */
export function statutBiologique(denomination) {
  return groupeBiologique(denomination)?.role ?? null;
}

/** Les noms des biosimilaires, normalisés, pour la requête du portrait. */
export const nomsBiosimilaires = () => lire().biosimilaires;
export const sourceBiosimilaires = () => lire().source;

// Une mention dans l’annexe n’est pas une décision de dispensation.
// Les deux groupes du dénosumab ont la même DCI mais des références distinctes.
export function groupeBiologique(denomination) {
  const nom = normal(denomination);
  if (sansBiosimilaire(nom)) return null;
  const listes = lire();
  for (const groupe of listes.groupes) {
    const [reference] = groupe.references;
    const bio = groupe.biosimilaires.find(marque => commencePar(nom, marque));
    if (!bio && !commencePar(nom, reference)) continue;
    const annexe = listes.substitution?.groupes.find(ligne => ligne.reference === reference);
    const inscritArrete = Boolean(annexe && (!bio || annexe.biosimilaires.includes(bio)));
    return { substance: groupe.substance, reference, inscritArrete, role: bio ? 'biosimilaire' : 'reference' };
  }
  return null;
}

/** Texte de l'arrêté et liens sortants, ceux-ci réduits à http et https. */
export const substitutionBiosimilaires = () => {
  const substitution = lire().substitution;
  return substitution && {
    ...substitution,
    url_arrete: lienWeb(substitution.url_arrete),
    url_conditions: lienWeb(substitution.url_conditions),
  };
};
