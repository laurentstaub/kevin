import { deaccent } from './text.js';

const cle = texte => deaccent(texte).toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();

// Uniquement des intitulés entiers. Pas de rapprochement par racine, classe,
// marque, association, voie d'administration ou ressemblance orthographique.
const alias = new Map([
  ["acetate d'ulipristal", 'ulipristal acetate'],
  ['acide acetylsalicylique', 'aspirine = acide acetylsalicylique'],
  ['carbocisteine', 'carbocisteine = carbocysteine'],
  ['glibenclamide', 'glibenclamide = glyburide'],
  ['mifepristone', 'mifepristone = ru 486'],
  ['racecadotril', 'racecadotril = acetorphan'],
  ['propylthiouracile', 'propylthiouracile = ptu'],
  ['acide spaglumique', 'acide n-acetyl-aspartyl-glutamique = acide spaglumique'],
]);

// Quelques formes salifiées sans FT dans la BDPM. Ne pas retirer les esters.
function base(nom) {
  return nom.replace(/ (?:base|anhydre|(?:mono|di|tri)hydratee?)$/, '')
    .replace(/^(.+) \((.+ (?:de|d'))\)$/, '$2 $1').replace("d' ", "d'")
    .replace(/^(?:dichlorhydrate|chlorhydrate|bromhydrate|sulfate|nitrate|mesilate|maleate|tartrate|succinate|fumarate|bromure|chlorure|citrate) (?:de |d')/, '')
    .replace(/ (?:monosodique|sodique|calcique)$/, '');
}

export function indexerCrat(catalogue, substances) {
  const pages = new Map();
  for (const { title, url } of catalogue) {
    if (!/^https:\/\/www\.lecrat\.fr\/\d+\/$/.test(url)) continue;
    const titre = title.replaceAll('&#8211;', '–').replaceAll('&rsquo;', '’').trim();
    const parties = titre.match(/^(.+?)\s*[-–—]\s*(Grossesse|Allaitement)$/i);
    if (!parties) continue;
    const nom = parties[1].trim();
    const theme = parties[2].toLowerCase();
    const id = cle(nom);
    if (!pages.has(id)) pages.set(id, { nom, codes: [], grossesse: new Set(), allaitement: new Set() });
    pages.get(id)[theme].add(url);
  }

  const parCode = new Map();
  for (const { code_substance: code, denomination_substance: nom } of substances) {
    const exact = cle(nom);
    const simple = base(exact);
    const page = pages.get(exact) ?? pages.get(alias.get(exact)) ?? pages.get(simple) ?? pages.get(alias.get(simple));
    if (!page) continue;
    if (!parCode.has(code)) parCode.set(code, new Set());
    parCode.get(code).add(page);
  }
  for (const [code, candidats] of parCode) {
    if (candidats.size === 1) [...candidats][0].codes.push(code);
  }

  // Plusieurs pages de même intitulé (lévonorgestrel) : ne pas choisir.
  const unique = urls => urls.size === 1 ? [...urls][0] : undefined;
  return [...pages.values()].map(({ nom, codes, grossesse, allaitement }) => ({
    nom, codes: codes.sort(), grossesse: unique(grossesse), allaitement: unique(allaitement),
  })).filter(entree => entree.codes.length && (entree.grossesse || entree.allaitement))
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
}
