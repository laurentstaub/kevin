/**
 * Interactions entre médicaments nommés dans une même saisie, lues dans la
 * rubrique 4.5 des RCP, dans les deux sens : ce que le RCP de A dit de B, et
 * ce que celui de B dit de A. Les deux se lisent séparément parce qu'ils
 * divergent souvent : l'un nomme la substance, l'autre parle de sa classe.
 *
 * On cherche le nom de la substance (et ses noms courants), puis les groupes
 * du thésaurus de l'ANSM auxquels elle appartient (« anti-inflammatoires non
 * stéroïdiens », « anticoagulants oraux ») : c'est l'ANSM qui dit qu'une
 * substance fait partie d'un groupe (data/thesaurus-ansm/groupes.json, extrait
 * tel quel du thésaurus). Chaque passage dit s'il a été trouvé par la substance
 * ou par le groupe. Un silence ne vaut jamais absence d'interaction, et la page le dit.
 *
 * Le niveau est celui du thésaurus de l'ANSM, lu dans l'intitulé sous lequel
 * tombe le passage ; à défaut, dans le passage lui-même. Le passage est cité
 * tel quel, jamais reformulé.
 *
 * Au-dessus des RCP, le thésaurus lui-même (data/thesaurus-ansm/couples.json,
 * version finale de septembre 2023) : le couple tel que l'ANSM l'écrit, son
 * niveau, son mécanisme et sa conduite à tenir. Il couvre aussi ce qui n'a
 * pas de RCP : le pamplemousse, l'alcool.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';
import { deaccent } from './text.js';
import { phrases } from './citations.js';
import { correspondances } from './synonymes.js';
import { dci, specialite, phrase } from './casse.js';

/** Du plus grave au moins grave ; `null` : le RCP ne classe pas le passage. */
export const NIVEAUX = {
  ci: 'Contre-indiquée',
  deconseillee: 'Déconseillée',
  pe: 'Précaution d’emploi',
  apec: 'À prendre en compte',
};
const RANG = { ci: 0, deconseillee: 1, pe: 2, apec: 3 };
const rang = (niveau) => RANG[niveau] ?? 4;

/** Médicaments comparés au plus : au-delà, les paires se comptent par dizaines. */
export const MEDICAMENTS_MAX = 5;
/** Passages distincts montrés par sens ; le reste est compté. */
export const PASSAGES_MAX = 4;
/** Au-delà, un passage est réduit à ses phrases qui nomment la substance. */
const BLOC_MAX = 500;

/**
 * Minuscules sans accents, apostrophe droite, **même longueur** que l'entrée :
 * les positions trouvées dans le texte plié valent dans le texte d'origine.
 */
export function plier(texte) {
  return String(texte ?? '').split('')
    .map((car) => (car === '’' ? "'" : deaccent(car).toLowerCase()[0] ?? car))
    .join('');
}

// -------------------------------------------------------- les termes cherchés

/** Mots d'un nom de substance qui ne la désignent pas : sels, hydrates, articles. */
const ACCESSOIRES = new Set([
  'acide', 'de', 'd', 'du', 'des', 'la', 'le', 'l', 'dl', 'en', 'sous', 'forme', 'base', 'sel',
  'sodique', 'potassique', 'calcique', 'magnesique', 'disodique', 'lysine', 'lysinate', 'arginine',
  'sodium', 'potassium', 'magnesium',
  'chlorhydrate', 'bromhydrate', 'dichlorhydrate', 'monochlorhydrate',
  'anhydre', 'monohydrate', 'dihydrate', 'trihydrate', 'hemihydrate', 'sesquihydrate', 'hydrate',
  'maleate', 'hydrogenomaleate', 'tartrate', 'hydrogenotartrate', 'mesilate', 'mesylate',
  'besilate', 'fumarate', 'hemifumarate', 'succinate', 'sulfate', 'phosphate', 'acetate',
  'citrate', 'oxalate', 'lactate', 'gluconate', 'tosilate', 'embonate', 'pivalate',
]);

/** Anions d'un sel minéral : jamais la substance quand un ion l'accompagne. */
const ANIONS = new Set([
  'chlorure', 'carbonate', 'bicarbonate', 'hydrogenocarbonate', 'oxyde', 'hydroxyde',
  'glycerophosphate', 'pidolate', 'iodure', 'fluorure', 'bromure',
]);
/** Ions qui sont la substance quand le reste du nom n'est qu'un anion. */
const IONS = new Set(['sodium', 'potassium', 'magnesium', 'calcium']);

/**
 * Racine d'un mot de substance : « acétylsalicylique » et « acétylsalicylate »
 * donnent « acetylsalicyl », que nomment aussi bien le RCP de la warfarine que
 * celui de Kardégic. Une racine trop courte reste le mot entier.
 */
export function racine(mot) {
  const court = mot.replace(/(?:ique|ate)$/, '');
  return court !== mot && court.length >= 6 ? court : mot;
}

/** Mots qui désignent une substance, sans sel ni article. Jamais vide : à défaut, le mot le plus long. */
export function motsUtiles(nom) {
  const mots = plier(nom).split(/[^a-z0-9]+/).filter(Boolean);
  const utiles = mots.filter((mot) => mot.length >= 4 && !ACCESSOIRES.has(mot));
  // « chlorure de potassium », « carbonate de calcium » : l'ion est la substance, l'anion ne l'est pas.
  const sansAnion = utiles.filter((mot) => !ANIONS.has(mot));
  if (sansAnion.length) return sansAnion;
  const ions = mots.filter((mot) => IONS.has(mot));
  if (ions.length) return ions;
  if (utiles.length) return utiles;
  const long = mots.reduce((a, b) => (b.length > a.length ? b : a), '');
  return long ? [long] : [];
}

/**
 * Termes à chercher dans un texte pour désigner ces substances : racines, plus
 * les noms courants qui leur correspondent (« aspirine »).
 */
export function termes(substances) {
  const racines = new Set(substances.flatMap(motsUtiles).map(racine));
  for (const [courant, substance] of correspondances()) {
    if (motsUtiles(substance).map(racine).some((rac) => racines.has(rac))) racines.add(plier(courant));
  }
  return [...racines].filter(Boolean).sort();
}

/**
 * Motif commun à Postgres (ARE) et à JavaScript, sur texte plié.
 * `prefixes` : racines de substance, en début de mot (« acetylsalicyl »).
 * `entiers` : termes de classe, en mots entiers, pluriel en s ou x toléré ;
 * espaces, tirets et apostrophes indifférents (« anti-inflammatoires »,
 * « l’enzyme » : Postgres ne plie pas l'apostrophe typographique).
 */
export function motif(prefixes, entiers = []) {
  const debuts = prefixes.map((terme) => terme.replace(/[^a-z0-9 ]/g, '').replace(/ +/g, ' '))
    .filter(Boolean);
  const mots = entiers
    .map((terme) => plier(terme).split(/[^a-z0-9]+/).filter(Boolean).join('[^a-z0-9]{0,2}'))
    .filter(Boolean)
    .map((corps) => `${corps}[sx]?(?![a-z0-9])`);
  return `(^|[^a-z0-9])(${[...new Set([...debuts, ...mots])].join('|')})`;
}

// ---------------------------------------------------------------- les classes

const lireDonnees = (...chemin) => JSON.parse(readFileSync(path.join(ROOT, 'data', ...chemin), 'utf8'));

/** Groupes du thésaurus de l'ANSM, tels quels : nom, membres, formulations cherchées. */
export const GROUPES = lireDonnees('thesaurus-ansm', 'groupes.json').groupes;

/** Racines d'un nom de substance, l'ordre de la langue rétabli (« sodium (bicarbonate de) »). */
const racinesDe = (nom) => motsUtiles(remettreEnOrdre(nom)).map(racine);

// ------------------------------------------------------------ le thésaurus

/** Couples du thésaurus de l'ANSM, tels quels. */
export const COUPLES = lireDonnees('thesaurus-ansm', 'couples.json').couples;
const IDS_GROUPES = new Set(GROUPES.map((groupe) => idGroupe(groupe.nom)));

/** Identifiant d'un nom du thésaurus, sans accents ni ponctuation (même règle que les groupes). */
function idGroupe(nom) {
  return deaccent(nom).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Parties sans RCP que le thésaurus traite comme des substances : le mot qui
 * les désigne, la tête de l'entrée telle qu'écrite. Une tête absente du
 * thésaurus fait échouer le chargement.
 */
const HORS_RCP = {
  pamplemousse: 'PAMPLEMOUSSE (JUS ET FRUIT)',
  alcool: 'ALCOOL (BOISSON OU EXCIPIENT)',
  // « alcool » passe en « éthanol » par la table des noms courants.
  ethanol: 'ALCOOL (BOISSON OU EXCIPIENT)',
};
const TETES = new Set(COUPLES.map((couple) => couple.de));
for (const tete of Object.values(HORS_RCP)) {
  if (!TETES.has(tete)) throw new Error(`thésaurus : tête introuvable, ${tete}`);
}

/** Mots qui désignent une partie sans RCP (« pamplemousse », « alcool »). */
export const MOTS_HORS_RCP = Object.keys(HORS_RCP);

/** Une partie sans RCP (« jus de pamplemousse », « alcool ») ; null pour un médicament. */
export function partieHorsRcp(element) {
  const mots = plier(element).split(/[^a-z0-9]+/).filter(Boolean);
  const cle = mots.find((mot) => HORS_RCP[mot]);
  if (!cle) return null;
  const tete = HORS_RCP[cle];
  return {
    element,
    // « PAMPLEMOUSSE (JUS ET FRUIT) » → « Pamplemousse (jus et fruit) ».
    libelle: phrase(tete),
    type: 'hors-rcp',
    tete,
    substances: [],
    // Ce que les RCP des autres en disent : « jus de pamplemousse », « alcool ».
    termes: motsUtiles(tete.replace(/\([^()]*\)/g, ' ')).map(racine),
    atc: [],
    classes: [],
    cis: [],
  };
}

/**
 * Un nom du thésaurus désigne-t-il ce médicament ? Un groupe, s'il en est
 * membre (« AUTRES AINS » : le groupe, quand les deux en sont) ; une substance
 * ou une association, si toutes ses racines sont parmi les siennes ; une
 * partie sans RCP, par sa tête exacte.
 */
export function designe(nom, med) {
  if (med.tete) return nom === med.tete;
  const groupe = idGroupe(nom.replace(/^AUTRES\s+/, '').replace(/\s*\(AUTRES\)$/, ''));
  if (IDS_GROUPES.has(groupe)) return (med.classes ?? []).some((classe) => classe.id === groupe);
  const siennes = new Set((med.substances ?? []).flatMap(racinesDe));
  // « THÉOPHYLLINE (ET, PAR EXTRAPOLATION, AMINOPHYLLINE) » : le nom, sans sa précision.
  const parties = nom.replace(/\([^()]*\)/g, ' ').split(/\s\+\s/);
  const racines = parties.flatMap((partie) => motsUtiles(partie).map(racine));
  return racines.length > 0 && racines.every((rac) => siennes.has(rac));
}

/**
 * Couples du thésaurus entre deux médicaments, dans un sens ou dans l'autre,
 * le plus grave d'abord. Le thésaurus écrit souvent le couple deux fois (sous
 * chaque tête) : une seule fois ici.
 * @returns {{ de: string, avec: string, niveau: string, niveaux: string[], libelleNiveau: string, mecanisme: string, conduite: string }[]}
 */
export function couplesEntre(a, b, couples = COUPLES) {
  const vus = new Set();
  return couples
    .filter((couple) => (designe(couple.de, a) && designe(couple.avec, b)) || (designe(couple.de, b) && designe(couple.avec, a)))
    .filter((couple) => {
      const cle = `${couple.niveau}|${plier(couple.mecanisme)}`;
      if (vus.has(cle)) return false;
      vus.add(cle);
      return true;
    })
    .map((couple) => ({
      ...couple,
      libelleNiveau: couple.niveaux.map((niveau) => NIVEAUX[niveau]).join(' · '),
    }))
    .sort((c1, c2) => rang(c1.niveaux[0]) - rang(c2.niveaux[0]));
}

/**
 * Groupes d'un médicament : ceux dont l'un des membres est l'une de ses
 * substances (toutes les racines du membre, sel et acide mis à part :
 * « acide valproïque » est le valproate de sodium, « candésartan cilexetil » le
 * candésartan cilexetil).
 * @returns {{ id: string, nom: string, termes: string[] }[]}
 */
export function classesDe(substances, groupes = GROUPES) {
  const racines = new Set(substances.flatMap(racinesDe));
  return groupes
    .filter((groupe) => groupe.membres.some((membre) => {
      const siennes = racinesDe(membre);
      return siennes.length > 0 && siennes.every((rac) => racines.has(rac));
    }))
    .map(({ id, nom, termes: formulations }) => ({ id, nom: phrase(nom), termes: formulations }));
}

// --------------------------------------------------- les passages de la 4.5

/** Intitulés des quatre niveaux, avec leurs variantes de rédaction relevées dans la base. */
// « … précautions d'emploi ou à prendre en compte » : un seul intitulé, le niveau le plus fort.
const INTITULE = /associations? (contre-indiquees?|deconseillees?|(?:faisant l'objet|necessitant)(?: d'une| de| des| une)? precautions? d'emploi(?: ou a prendre en compte)?|a prendre en compte)/g;

const niveauIntitule = (texte) => {
  if (texte.startsWith('contre')) return 'ci';
  if (texte.startsWith('deconseill')) return 'deconseillee';
  if (texte.includes('precaution')) return 'pe';
  return 'apec';
};

/** Niveau dit par une phrase, quand aucun intitulé ne le précède. */
function niveauDuPassage(plie) {
  if (/contre-indiqu/.test(plie)) return 'ci';
  if (/deconseill/.test(plie)) return 'deconseillee';
  return null;
}

/** Au-delà, une « phrase » sans ponctuation est un tableau aplati : son niveau peut viser une autre ligne. */
const PHRASE_NIVEAU_MAX = 300;

/**
 * Niveau lu dans la prose : seulement dans une phrase courte qui nomme ce qui
 * a été trouvé, et après lui. « Acide fusidique : déconseillé … Amiodarone »
 * (tableau aplati) ne fait pas de l'amiodarone une association déconseillée.
 */
export function niveauProse(texte, critere) {
  for (const phrase of decouper(texte)) {
    const plie = plier(phrase);
    const position = plie.search(critere);
    if (phrase.length > PHRASE_NIVEAU_MAX || position < 0) continue;
    // Le niveau suit ce qu'il qualifie : « l'association de X et Y est
    // déconseillée ». Placé avant, il vise une autre ligne du tableau.
    const niveau = niveauDuPassage(plie.slice(position));
    if (niveau) return { niveau, phrase };
  }
  return null;
}

/** Phrases d'un passage ; le point médian des RCP vaut une puce. */
const decouper = (texte) => phrases(texte.replace(/\s·\s/g, ' • '));

/**
 * Découpe une 4.5 en passages : par intitulé de niveau, puis par substance
 * annoncée (« + Acide acétylsalicylique », « · Anticoagulants oraux : »).
 * @returns {{ niveau: string|null, texte: string }[]}
 */
export function passages(texte) {
  const source = String(texte ?? '').replace(/\s+/g, ' ').trim();
  const plie = plier(source);

  const coupes = [{ debut: 0, niveau: null }];
  for (const trouve of plie.matchAll(INTITULE)) {
    coupes.push({ debut: trouve.index, corps: trouve.index + trouve[0].length, niveau: niveauIntitule(trouve[1]) });
  }

  const resultat = [];
  coupes.forEach((coupe, i) => {
    const fin = coupes[i + 1]?.debut ?? source.length;
    const segment = source.slice(coupe.corps ?? coupe.debut, fin);
    // Une substance annoncée ouvre un passage : « + Substance », ou, dans les RCP
    // qui n'emploient pas le « + », une puce ou un point médian. Sous un « + »,
    // les puces détaillent la même substance (doses) et restent dans son passage.
    const parPlus = segment.split(/(?:^|\s)\+(?=\s*[A-Za-zÀ-ÿ(])/);
    const blocs = parPlus.length > 1 ? parPlus : segment.split(/(?:^|\s)[•▪·](?=\s*[A-Za-zÀ-ÿ(])/);
    for (const bloc of blocs) {
      const propre = bloc.trim();
      if (propre) resultat.push({ niveau: coupe.niveau, texte: propre });
    }
  });
  return resultat;
}

/**
 * Passages d'une 4.5 qui nomment la substance, ou à défaut l'une de ses classes.
 * @param {string} texte
 * @param {RegExp|null} regex  motif() compilé des termes de la substance
 * @param {{ nom: string, regex: RegExp }[]} classes  motif() compilé de chaque classe
 * @returns {{ niveau: string|null, extrait: string, par: 'substance'|'classe', classe: string|null }[]}
 */
export function extraire(texte, regex, classes = []) {
  const trouves = [];
  for (const passage of passages(texte)) {
    const plie = plier(passage.texte);
    const parSubstance = Boolean(regex?.test(plie));
    const classe = parSubstance ? null : classes.find((candidate) => candidate.regex.test(plie));
    if (!parSubstance && !classe) continue;
    const critere = parSubstance ? regex : classe.regex;
    // Niveau lu sur tout le passage, avant toute coupe : la phrase qui le
    // porte n'est pas toujours parmi les premières.
    const prose = passage.niveau ? null : niveauProse(passage.texte, critere);
    let extrait = passage.texte;
    if (extrait.length > BLOC_MAX) {
      // Passage long, souvent de la prose : les phrases qui portent ce qui a
      // été trouvé, dont celle qui dit le niveau.
      const decoupe = decouper(extrait);
      const utiles = decoupe.filter((phrase) => critere.test(plier(phrase)));
      let retenues = (utiles.length ? utiles : decoupe).slice(0, 2);
      if (prose && !retenues.includes(prose.phrase)) retenues = [retenues[0], prose.phrase];
      extrait = retenues.join(' […] ');
    }
    trouves.push({
      niveau: passage.niveau ?? prose?.niveau ?? null,
      extrait,
      par: parSubstance ? 'substance' : 'classe',
      classe: classe?.nom ?? null,
    });
  }
  return trouves;
}

/** Part de mots communs au-delà de laquelle deux passages sont une même rédaction retouchée. */
const VOISINAGE = 0.8;

const motsDe = (texte) => new Set(plier(texte).split(/[^a-z0-9]+/).filter((mot) => mot.length >= 3));

/** Indice de Jaccard entre deux ensembles de mots. */
export function ressemblance(mots1, mots2) {
  let communs = 0;
  for (const mot of mots1) if (mots2.has(mot)) communs += 1;
  const total = mots1.size + mots2.size - communs;
  return total === 0 ? 1 : communs / total;
}

/**
 * Fusionne les rédactions voisines d'un même passage (« tels que » / « par
 * exemple » d'un générique à l'autre), à niveau, provenance et classe égaux.
 * La rédaction portée par le plus de RCP est citée ; les autres sont comptées.
 */
export function fusionnerVoisins(groupes) {
  const gardes = [];
  const motsGardes = [];
  for (const groupe of [...groupes].sort((g1, g2) => g2.cis.size - g1.cis.size)) {
    const mots = motsDe(groupe.extrait);
    const rangHote = gardes.findIndex((garde, i) => garde.niveau === groupe.niveau && garde.par === groupe.par
      && garde.classe === groupe.classe && ressemblance(motsGardes[i], mots) >= VOISINAGE);
    if (rangHote >= 0) {
      for (const cis of groupe.cis) gardes[rangHote].cis.add(cis);
      gardes[rangHote].variantes += 1;
    } else {
      gardes.push({ ...groupe, cis: new Set(groupe.cis), variantes: 0 });
      motsGardes.push(mots);
    }
  }
  return gardes;
}

/**
 * Regroupe les passages identiques de plusieurs RCP (génériques d'un même
 * princeps) : un passage, le nombre de RCP qui le portent, un RCP pour le lien.
 */
export function regrouper(lignes, regex, classes = []) {
  const groupes = new Map();
  for (const ligne of lignes) {
    if (!ligne.texte) continue;
    for (const { niveau, extrait, par, classe } of extraire(ligne.texte, regex, classes)) {
      const cle = plier(extrait).replace(/[^a-z0-9]+/g, ' ').trim();
      const groupe = groupes.get(cle);
      if (groupe) {
        groupe.cis.add(ligne.code_cis);
      } else {
        groupes.set(cle, {
          niveau, extrait, par, classe, cis: new Set([ligne.code_cis]),
          exemple: { cis: ligne.code_cis, denomination: ligne.denomination_medicament, ancre: `rcp-${ligne.position}` },
        });
      }
    }
  }
  return fusionnerVoisins([...groupes.values()])
    .map(({ cis, ...groupe }) => ({ ...groupe, nb: cis.size, rcp: [...cis], libelleNiveau: NIVEAUX[groupe.niveau] ?? null }))
    // À niveau égal, la substance nommée avant la classe.
    .sort((a, b) => rang(a.niveau) - rang(b.niveau)
      || Number(a.par === 'classe') - Number(b.par === 'classe') || b.nb - a.nb);
}

// ------------------------------------------------------------------ la base

const motsSql = (expr) => `' ' || regexp_replace(public.f_unaccent(lower(${expr})), '[^a-z0-9]+', ' ', 'g') || ' '`;

/**
 * Un médicament de la saisie (« kardegic », « acide acetylsalicylique ») :
 * ses substances et les spécialités dont on lit le RCP. Une substance garde
 * ses spécialités à substance unique quand il y en a : le RCP d'une association
 * parle aussi de l'autre substance.
 * @returns {Promise<object|null>} null si la base ne le connaît pas
 */
export async function resoudre(pool, element) {
  const { rows } = await pool.query(
    `WITH par_substance AS (
       SELECT DISTINCT c.code_cis FROM dbpm.cis_compo_bdpm c
       WHERE c.nature_composant = 'SA'
         AND public.f_unaccent(lower(c.denomination_substance)) LIKE '%' || $1 || '%'
         AND ${motsSql('c.denomination_substance')} LIKE '% ' || $1 || ' %'
     ),
     par_marque AS (
       SELECT m.code_cis FROM dbpm.cis_bdpm m
       WHERE NOT EXISTS (SELECT 1 FROM par_substance)
         AND public.f_unaccent(lower(m.denomination_medicament)) LIKE $1 || '%'
         AND ${motsSql('m.denomination_medicament')} LIKE ' ' || $1 || ' %'
     )
     SELECT m.code_cis, m.denomination_medicament,
            (m.etat_commercialisation = 'Commercialisée') AS commercialise,
            EXISTS (SELECT 1 FROM par_substance) AS par_substance,
            ARRAY(SELECT DISTINCT c.denomination_substance FROM dbpm.cis_compo_bdpm c
                  WHERE c.code_cis = m.code_cis AND c.nature_composant = 'SA') AS substances,
            -- Absence normale : un tiers des spécialités n'a pas de classe ATC.
            ARRAY(SELECT a.atc_code FROM ref.cis_atc_mapping a WHERE a.code_cis = m.code_cis) AS atc
     FROM dbpm.cis_bdpm m
     WHERE m.code_cis IN (SELECT code_cis FROM par_substance UNION SELECT code_cis FROM par_marque)
        -- Un code CIS (depuis la fiche produit) : cette spécialité seule.
        OR m.code_cis = $1`,
    [element],
  );
  return choisir(element, rows);
}

/** Spécialité de la fiche produit : son RCP seul, ses substances, nom sans la forme. */
function specialiteSeule(row) {
  const substances = uneParRacine(row.substances);
  const atc = [...new Set(row.atc ?? [])].sort();
  return {
    element: row.code_cis,
    // « DEPAKINE CHRONO 500 mg, comprimé… » → « Depakine Chrono 500 mg ».
    libelle: specialite(row.denomination_medicament.split(/,\s/)[0]),
    type: 'specialite',
    substances,
    termes: termes(substances),
    atc,
    classes: classesDe(substances),
    cis: [row.code_cis],
  };
}

/** Mots de la saisie dans la graphie de la base, accents compris : « acetylsalicylique » → « ACÉTYLSALICYLIQUE ». */
function graphie(element, substances) {
  const mots = substances.flatMap((substance) => substance.split(/[^\p{L}\p{N}-]+/u));
  return element.split(' ')
    .map((mot) => mots.find((original) => plier(original) === mot) ?? mot)
    .join(' ');
}

/**
 * Une substance par racine : la BDPM écrit « ACÉTYLSALICYLATE DE DL-LYSINE » et
 * « DL-LYSINE (ACÉTYLSALICYLATE DE) » pour la même. La graphie sans parenthèse
 * l'emporte : « valproate de sodium », pas « sodium (valproate de) ».
 */
export function uneParRacine(noms) {
  const parRacine = new Map();
  for (const nom of noms) {
    const cle = motsUtiles(nom).map(racine).sort().join(' ');
    const deja = parRacine.get(cle);
    if (!deja || (deja.includes('(') && !nom.includes('('))) parRacine.set(cle, nom);
  }
  return [...parRacine.values()].map(remettreEnOrdre).sort();
}

/** « CLOPIDOGREL (HYDROGÉNOSULFATE DE) » → « HYDROGÉNOSULFATE DE CLOPIDOGREL », l'ordre de la langue. */
export function remettreEnOrdre(nom) {
  const inverse = /^(.+?)\s*\(([^()]+?\s(?:DE|D['’]|de|d['’]))\)$/u.exec(nom.trim());
  if (!inverse) return nom;
  const [, substance, sel] = inverse;
  return /['’]$/.test(sel) ? `${sel}${substance}` : `${sel} ${substance}`;
}

/** Un code CIS désigne une spécialité précise : celle de la fiche produit. */
export const estCis = (element) => /^\d{8}$/.test(element);

/** Partie pure de `resoudre` : substances retenues, spécialités lues, libellé. */
export function choisir(element, rows) {
  if (estCis(element)) rows = rows.filter((row) => row.code_cis === element);
  if (rows.length === 0) return null;
  if (estCis(element)) return specialiteSeule(rows[0]);
  const parSubstance = rows[0].par_substance;
  const mots = element.split(' ');
  const nomme = (substance) => mots.every((mot) => ` ${plier(substance).replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${mot} `));

  let retenues = rows;
  if (parSubstance) {
    const seules = rows.filter((row) => row.substances.length === 1);
    if (seules.length) retenues = seules;
  } else {
    // « Dafalgan » : DAFALGAN 500 mg, pas DAFALGAN CODEINE, une autre association.
    const marque = rows.filter((row) => /^\s*(?:[0-9,]|$)/.test(plier(row.denomination_medicament).slice(element.length)));
    if (marque.length) retenues = marque;
  }
  const commercialisees = retenues.filter((row) => row.commercialise);
  if (commercialisees.length) retenues = commercialisees;

  const substances = uneParRacine(retenues.flatMap((row) => row.substances)
    .filter((substance) => !parSubstance || nomme(substance)));
  const atc = [...new Set(retenues.flatMap((row) => row.atc ?? []))].sort();
  const libelle = parSubstance
    ? dci(graphie(element, substances))
    // « DIFFU K 600 mg, gélule » → « Diffu K » : le nom jusqu'au dosage ou à la forme.
    : specialite(retenues[0].denomination_medicament.split(/,\s|\s(?=\d)/)[0]);

  return {
    element,
    libelle,
    type: parSubstance ? 'substance' : 'marque',
    substances,
    termes: termes(substances),
    atc,
    classes: classesDe(substances),
    cis: retenues.map((row) => row.code_cis),
  };
}

/**
 * Ce que les 4.5 des RCP de `a` disent des substances de `b`, puis de ses
 * classes. Les termes que `a` partage avec `b` sont écartés : le RCP du
 * paracétamol parle du paracétamol à chaque phrase, ce n'est pas une
 * interaction. Une classe commune reste cherchée, mais seulement précédée de
 * « autre(s) » : « autres AINS » dans le RCP d'un AINS est précisément
 * l'interaction, alors que le RCP de l'oméprazole nomme « IPP » partout.
 */
export async function sens(pool, a, b) {
  const propres = new Set(a.termes);
  const cherches = b.termes.filter((terme) => !propres.has(terme));
  const siennes = new Set((a.classes ?? []).map((classe) => classe.id));
  const classes = (b.classes ?? []).map((classe) => (siennes.has(classe.id)
    ? { ...classe, termes: classe.termes.flatMap((terme) => [`autre ${terme}`, `autres ${terme}`]) }
    : classe));
  const base = {
    de: a.libelle,
    sur: b.libelle,
    // Partie sans RCP (pamplemousse, alcool) : rien à lire dans ce sens.
    horsRcp: a.type === 'hors-rcp',
    cherche: b.type === 'substance' ? b.libelle : b.substances.map(dci).join(', ') || b.libelle,
    classes: classes.map((classe) => classe.nom),
  };
  if (cherches.length === 0) return { ...base, rcp: 0, citant: 0, passages: [], autres: 0, niveau: null, sansObjet: true };
  const source = motif(cherches, classes.flatMap((classe) => classe.termes));
  const { rows } = await pool.query(
    `SELECT s.code_cis, m.denomination_medicament, s.position,
            CASE WHEN public.f_unaccent(lower(s.texte)) ~ $2 THEN s.texte END AS texte
     FROM docs.rcp_sections s
     JOIN dbpm.cis_bdpm m ON m.code_cis = s.code_cis
     WHERE s.code_cis = ANY($1::text[]) AND (s.numero = '4.5' OR s.numero LIKE '4.5.%')
       AND s.document_type = 'rcp' AND s.texte ~ '[[:alnum:]]'
     ORDER BY length(m.denomination_medicament), s.code_cis, s.position`,
    [a.cis, source],
  );
  const regex = new RegExp(motif(cherches));
  const parClasse = classes.map((classe) => ({ nom: classe.nom, regex: new RegExp(motif([], classe.termes)) }));
  const groupes = regrouper(rows, regex, parClasse);
  const lus = new Set(rows.map((row) => row.code_cis));
  const citant = new Set(rows.filter((row) => row.texte).map((row) => row.code_cis));
  return {
    ...base,
    rcp: lus.size,
    citant: citant.size,
    passages: groupes.slice(0, PASSAGES_MAX),
    autres: Math.max(0, groupes.length - PASSAGES_MAX),
    niveau: groupes[0]?.niveau ?? null,
    // RCP qui portent ce niveau : un sur soixante et onze ne vaut pas la majorité.
    auNiveau: new Set(groupes.filter((groupe) => groupe.niveau === (groupes[0]?.niveau ?? null)).flatMap((groupe) => groupe.rcp)).size,
    // Rien trouvé : la 4.5 à lire soi-même, celle de la première spécialité.
    lecture: rows[0]
      ? { cis: rows[0].code_cis, denomination: rows[0].denomination_medicament, ancre: `rcp-${rows[0].position}` }
      : null,
  };
}

/** Substances communes : deux noms pour une même molécule, risque de surdosage. */
export function communes(a, b) {
  const racines = new Set(a.substances.flatMap(motsUtiles).map(racine));
  return b.substances.filter((substance) => motsUtiles(substance).map(racine).some((rac) => racines.has(rac)));
}

/**
 * Classes ATC de niveau 4 (cinq caractères) communes à deux médicaments :
 * deux IPP, deux AINS. Rien quand ils partagent une substance, déjà signalée.
 */
export function memesClasses(a, b) {
  if (communes(a, b).length) return [];
  const niveau4 = (med) => new Set((med.atc ?? []).filter((code) => code.length >= 5).map((code) => code.slice(0, 5)));
  const deB = niveau4(b);
  return [...niveau4(a)].filter((code) => deB.has(code)).sort();
}

// ----------------------------------------------------------------- le cache

/** Les données changent au mieux une fois par mois ; une heure suffit à servir les retours en arrière. */
const DUREE_CACHE = 60 * 60 * 1000;
const TAILLE_CACHE = 500;
const cache = new Map();

/** Valeur mémorisée, ou calculée puis mémorisée. Une erreur n'est pas mémorisée. */
async function memoriser(cle, calcul) {
  const trouve = cache.get(cle);
  if (trouve && trouve.jusqua > Date.now()) return trouve.valeur;
  const valeur = await calcul();
  if (cache.size >= TAILLE_CACHE) cache.delete(cache.keys().next().value);
  cache.set(cle, { valeur, jusqua: Date.now() + DUREE_CACHE });
  return valeur;
}

/** Pour les tests et après un rechargement de la base. */
export function viderCache() {
  cache.clear();
}

/** Libellés des classes ATC, en une requête. */
async function libellesAtc(pool, codes) {
  if (codes.length === 0) return new Map();
  const { rows } = await pool.query(
    'SELECT atc_code, atc_label FROM ref.atc_classification WHERE atc_code = ANY($1::text[])',
    [codes],
  );
  return new Map(rows.map((row) => [row.atc_code, phrase(row.atc_label)]));
}

/**
 * Toutes les paires d'une liste de médicaments, la plus grave d'abord ; à
 * niveau égal, celles qui citent ou partagent une classe avant le silence.
 * Les paires se calculent en parallèle, chaque sens est mémorisé.
 * @param {string[]} elements  sortie de reconnaitreMedicaments
 */
export async function chercherInteractions(pool, elements) {
  if (elements.length > MEDICAMENTS_MAX) throw new RangeError('Trop de médicaments');
  const { rows: [version] } = await pool.query('SELECT max(parsed_at)::text AS date FROM docs.document_parse');
  const retenus = elements;
  // Une partie sans RCP d'abord : « alcool » trouverait sinon les antiseptiques à l'éthanol.
  const resolus = await Promise.all(retenus.map((element) => memoriser(`m:${version.date}:${element}`,
    async () => partieHorsRcp(element) ?? resoudre(pool, element))));
  const medicaments = resolus.filter(Boolean);
  const inconnus = retenus.filter((_, i) => !resolus[i]);

  const couples = [];
  for (let i = 0; i < medicaments.length; i += 1) {
    for (let j = i + 1; j < medicaments.length; j += 1) couples.push([medicaments[i], medicaments[j]]);
  }
  const lire = (a, b) => memoriser(`s:${version.date}:${a.element}>${b.element}`, () => sens(pool, a, b));
  const lus = await Promise.all(couples.map(([a, b]) => Promise.all([lire(a, b), lire(b, a)])));
  const classes = couples.map(([a, b]) => memesClasses(a, b));
  const libelles = await libellesAtc(pool, [...new Set(classes.flat())]).catch(() => new Map());

  const paires = couples.map(([a, b], rangCouple) => {
    const [ab, ba] = lus[rangCouple];
    const source = rang(ab.niveau) <= rang(ba.niveau) ? ab : ba;
    // Le thésaurus d'abord : son niveau fait le titre ; à défaut, celui des RCP.
    const ansm = couplesEntre(a, b);
    const niveauAnsm = ansm[0]?.niveaux[0] ?? null;
    const niveau = niveauAnsm ?? source.niveau;
    return {
      a, b, sens: [ab, ba], ansm, niveau,
      // Niveau composé du thésaurus (« CI · Déconseillée · À prendre en compte ») : en entier,
      // car il dépend de la dose ou de l'indication, que la conduite à tenir précise.
      libelleNiveau: niveauAnsm ? ansm[0].libelleNiveau : (NIVEAUX[niveau] ?? null),
      niveauSource: niveauAnsm ? 'ansm' : (niveau ? 'rcp' : null),
      // Niveau porté par une minorité des RCP lus : la page le précise.
      minorite: !niveauAnsm && niveau && source.auNiveau * 2 < source.citant
        ? { de: source.de, nb: source.auNiveau, sur: source.citant } : null,
      communes: communes(a, b).map(dci),
      memeClasse: classes[rangCouple].map((code) => ({ code, libelle: libelles.get(code) ?? code })),
      cite: ab.citant + ba.citant > 0,
    };
  });
  const signal = (paire) => Number(paire.ansm.length > 0 || paire.cite || paire.memeClasse.length > 0 || paire.communes.length > 0);
  paires.sort((p1, p2) => rang(p1.niveau) - rang(p2.niveau) || signal(p2) - signal(p1));
  return { medicaments, inconnus, paires };
}

/**
 * Une saisie qui nomme les substances d'une association commercialisée
 * (« paracetamol codeine ») désigne ce produit, pas une interaction.
 */
export async function estAssociation(pool, elements) {
  const { rows } = await pool.query(
    `SELECT EXISTS (
       SELECT 1 FROM dbpm.cis_bdpm m
       WHERE (SELECT bool_and(
                ${motsSql('m.denomination_medicament')} LIKE '% ' || e || ' %'
                OR EXISTS (SELECT 1 FROM dbpm.cis_compo_bdpm c
                           WHERE c.code_cis = m.code_cis AND c.nature_composant = 'SA'
                             AND ${motsSql('c.denomination_substance')} LIKE '% ' || e || ' %'))
              FROM unnest($1::text[]) AS e)
         AND m.code_cis IN (
           SELECT code_cis FROM dbpm.cis_compo_bdpm
           WHERE public.f_unaccent(lower(denomination_substance)) LIKE '%' || $1[1] || '%'
           UNION
           SELECT code_cis FROM dbpm.cis_bdpm
           WHERE public.f_unaccent(lower(denomination_medicament)) LIKE '%' || $1[1] || '%')
     ) AS oui`,
    [elements],
  );
  return Boolean(rows[0]?.oui);
}
