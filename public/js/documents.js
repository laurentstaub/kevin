// Sections repliables, onglets, et ouverture au bon endroit depuis une ancre.
// La fiche est repliée au chargement : un lien vers un contenu replié doit
// l'ouvrir avant que le navigateur n'aille à l'ancre.
// Sans JavaScript, les <details> natifs et les sections rendues suffisent.

/**
 * Identifiant visé par une ancre (« #rcp-12 »). Une ancre mal encodée (« #a% »)
 * ferait lever decodeURIComponent et arrêterait tout le script : elle est lue telle quelle.
 */
function idDeAncre(hash) {
  const brut = String(hash ?? '').replace(/^#/, '');
  try {
    return decodeURIComponent(brut);
  } catch {
    return brut;
  }
}

const documents = document.querySelector('#documents');
const sommaire = document.querySelector('.sommaire-rcp');
const acces = document.querySelector('.acces-rcp');
function afficherSommaire(article) {
  if (!sommaire) return;
  sommaire.hidden = article?.dataset.type !== 'rcp';
  acces.hidden = sommaire.hidden || !acces.childElementCount;
}
// Barre de la fiche : blocs (Délivrance, Avis HAS…) et documents, un seul
// affiché. Les blocs sont des <details> natifs, ouverts une fois pour toutes :
// l'onglet les montre ou les cache, sans JavaScript ils se replient seuls.
const onglets = [...document.querySelectorAll('.fiche-nav .onglet[role="tab"]')];
const panneaux = onglets.map((onglet) => document.getElementById(onglet.getAttribute('aria-controls')));
const estDocument = (i) => Boolean(panneaux[i]?.matches('article.document'));
for (const panneau of panneaux) if (panneau?.tagName === 'DETAILS') panneau.open = true;

// Dernier document affiché : le filtre y reste quand un bloc est à l'écran.
let dernierDocument = panneaux.findIndex((panneau, i) => estDocument(i) && !panneau.hidden);

// Garder l’onglet visible sans déplacer la page lors d’un saut dans le RCP.
function cadrerOnglet() {
  const onglet = onglets.find(tab => tab.getAttribute('aria-selected') === 'true');
  if (!onglet) return;
  const ligne = onglet.parentElement;
  const cadre = ligne.getBoundingClientRect();
  const zone = onglet.getBoundingClientRect();
  if (zone.left < cadre.left) ligne.scrollLeft += zone.left - cadre.left;
  else if (zone.right > cadre.right) ligne.scrollLeft += zone.right - cadre.right;
}

// « until-found » : caché mais trouvable par la recherche du navigateur.
// Non supporté, il vaut `hidden`.
function activerOnglet(indice) {
  afficherSommaire(panneaux[indice]);
  if (estDocument(indice)) dernierDocument = indice;
  onglets.forEach((onglet, i) => {
    const actif = i === indice;
    onglet.setAttribute('aria-selected', actif ? 'true' : 'false');
    onglet.tabIndex = actif ? 0 : -1;
    if (panneaux[i]) panneaux[i].hidden = actif ? false : 'until-found';
  });
  cadrerOnglet();
}

// État servi par la page : le premier document, ou Alternatives sous un filtre.
if (onglets.length > 0) {
  const choisi = onglets.findIndex((onglet) => onglet.getAttribute('aria-selected') === 'true');
  activerOnglet(choisi === -1 ? 0 : choisi);
  if ('ResizeObserver' in window) new ResizeObserver(cadrerOnglet).observe(onglets[0].parentElement);
} else {
  afficherSommaire(documents?.querySelector('.document'));
}

// Le navigateur révèle seul un panneau trouvé : les onglets doivent suivre,
// sinon deux documents s'affichent à la fois.
panneaux.forEach((panneau, i) => {
  if (panneau) panneau.addEventListener('beforematch', () => activerOnglet(i));
});

onglets.forEach((onglet, i) => {
  onglet.addEventListener('click', () => activerOnglet(i));
  onglet.addEventListener('keydown', (e) => {
    const pas = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!pas) return;
    e.preventDefault();
    const suivant = (i + pas + onglets.length) % onglets.length;
    activerOnglet(suivant);
    onglets[suivant].focus();
  });
});

/**
 * Titre visible d'une cible : il porte la marge d'ancrage. Un bloc de la barre
 * n'a plus de titre : on vise la barre, qui le nomme, et le bloc dessous.
 */
function titreDe(cible) {
  if (cible.matches('details.en-ligne')) return document.querySelector('.fiche-nav') ?? cible;
  return cible.tagName === 'DETAILS' ? cible.querySelector(':scope > summary') ?? cible : cible;
}

/** Rend visible ce que désigne une ancre : onglet, puis blocs englobants. */
function reveler(id) {
  const cible = id && document.getElementById(id);
  if (!cible) return null;

  const indice = panneaux.findIndex((panneau) => panneau?.contains(cible));
  if (indice !== -1) activerOnglet(indice);

  // La cible peut être elle-même un <details>.
  for (let noeud = cible; noeud; noeud = noeud.parentElement) {
    if (noeud.tagName === 'DETAILS') noeud.open = true;
  }

  return cible;
}

document.addEventListener('click', (e) => {
  const lien = e.target.closest('a[href^="#"]');
  if (lien) reveler(idDeAncre(lien.hash));
});

window.addEventListener('hashchange', () => {
  reveler(idDeAncre(location.hash));
});

if (location.hash) {
  const cible = reveler(idDeAncre(location.hash));
  // Arrivée sur un bloc de la barre (#alternatives) : le navigateur a défilé
  // avant que la page ne soit stable ; on recale, barre visible au-dessus.
  if (cible?.matches('details.en-ligne')) {
    // Un tour plus tard : le navigateur refait son propre défilement au chargement.
    const recaler = () => setTimeout(() => titreDe(cible).scrollIntoView({ block: 'start' }), 0);
    if (document.readyState === 'complete') recaler();
    else addEventListener('load', recaler, { once: true });
  }
}

// « Tout déplier » / « Tout replier ».
for (const bouton of document.querySelectorAll('.deplier')) {
  const panneau = document.getElementById(bouton.dataset.cible);
  if (!panneau) continue;
  const blocs = [...panneau.querySelectorAll('details.rubrique')];
  const toutOuvert = () => blocs.every(bloc => bloc.open);
  const actualiser = () => {
    bouton.textContent = toutOuvert() ? 'Tout replier' : 'Tout déplier';
  };
  bouton.addEventListener('click', () => {
    const ouvrir = !toutOuvert();
    for (const bloc of blocs) bloc.open = ouvrir;
    actualiser();
  });
  panneau.addEventListener('toggle', actualiser, true);
  actualiser();
}

// ---------------------------------------------------------------------------
// Éléments collants : la barre, la dénomination et la bande. Le titre de la
// rubrique en cours colle sous eux par le seul CSS (product.css).

const barre = document.querySelector('.barre');
const titreColle = document.querySelector('.titre-colle');

// Filtre du document, dans la barre sous le champ de recherche : révélé avant
// toute mesure, puisqu'il donne une seconde ligne à la barre.
const filtre = documents ? barre?.querySelector('.filtre-doc') : null;
if (filtre) filtre.hidden = false;

// Hauteur réelle de la barre (sa ligne, sans son filet, que les éléments
// collés dessous recouvrent) : titres collants et ancres s'en écartent
// d'autant (--barre-h). Les fonctions de `suiviBarre` suivent ses changements.
const ligneBarre = barre?.querySelector('.barre-inner');
const suiviBarre = [];
let hauteurBarre = 0;
if (ligneBarre) {
  const mesurerBarre = () => {
    const hauteur = Math.ceil(ligneBarre.getBoundingClientRect().height);
    if (!hauteur || hauteur === hauteurBarre) return;
    hauteurBarre = hauteur;
    document.documentElement.style.setProperty('--barre-h', `${hauteur}px`);
    for (const suivre of suiviBarre) suivre(hauteur);
  };
  mesurerBarre();
  if ('ResizeObserver' in window) new ResizeObserver(mesurerBarre).observe(ligneBarre);
}

// Bande repliée sur plusieurs lignes : sa hauteur réelle remplace celle d'une
// ligne dans --signal-h, dont dépendent les titres collants et les ancres.
const bande = document.querySelector('.signaletique-inner');
if (bande) {
  const mesurer = () => {
    const hauteur = bande.getBoundingClientRect().height;
    if (hauteur > 0) document.documentElement.style.setProperty('--signal-h', `${hauteur}px`);
  };
  mesurer();
  if ('ResizeObserver' in window) new ResizeObserver(mesurer).observe(bande);
}

// ---------------------------------------------------------------------------
// Tableaux du document : enveloppe de défilement horizontal, pour ne pas
// écraser une posologie sur téléphone.
// Fait ici et non dans le gabarit : le HTML des rubriques vient de la BDPM.

const enveloppes = [];

for (const table of document.querySelectorAll(
  '.rubrique-corps table, .document-corps table',
)) {
  if (table.parentElement?.classList.contains('table-defilante')) continue;
  const enveloppe = document.createElement('div');
  enveloppe.className = 'table-defilante';
  table.replaceWith(enveloppe);
  enveloppe.append(table);
  enveloppes.push(enveloppe);
}

// Focalisable au clavier seulement s'il déborde, pour éviter des arrêts de
// tabulation inutiles.
function reglerDefilement() {
  for (const e of enveloppes) {
    const deborde = e.scrollWidth > e.clientWidth + 1;
    if (deborde === (e.tabIndex === 0)) continue;
    if (deborde) {
      e.tabIndex = 0;
      e.setAttribute('role', 'region');
      e.setAttribute('aria-label', 'Tableau, défilement horizontal');
    } else {
      e.removeAttribute('tabindex');
      e.removeAttribute('role');
      e.removeAttribute('aria-label');
    }
  }
}

if (enveloppes.length > 0) {
  let enAttente = false;
  const bientot = () => {
    if (enAttente) return;
    enAttente = true;
    requestAnimationFrame(() => { enAttente = false; reglerDefilement(); });
  };

  addEventListener('resize', bientot, { passive: true });
  // Une rubrique fermée mesure zéro : mesurer à l'ouverture.
  documents?.addEventListener('toggle', bientot, true);
  for (const onglet of onglets) onglet.addEventListener('click', bientot);
  bientot();
}

// ---------------------------------------------------------------------------
// Surlignage de la requête venue de « Dans les documents » (?q=…).
// Mots de 2 lettres et plus, hors mots vides ; accents et pluriels ignorés.
// Approximation du stemming de Postgres : suffixe libre de 0 à 4 lettres.

const MOTS_VIDES = new Set(['au', 'aux', 'avec', 'ce', 'dans', 'de', 'des', 'du', 'en', 'et',
  'la', 'le', 'les', 'ou', 'par', 'pas', 'pour', 'sur', 'un', 'une']);

const ACCENTS = { a: '[aàâä]', e: '[eéèêë]', i: '[iîï]', o: '[oôö]', u: '[uùûü]', c: '[cç]' };

function motifRequete(requete) {
  const racines = requete.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((mot) => mot.length >= 2 && !MOTS_VIDES.has(mot))
    // Pluriel retiré : « pointes » trouve « pointe ».
    .map((mot) => (mot.length > 3 ? mot.replace(/[sx]$/, '') : mot));
  if (racines.length === 0) return null;
  const alternatives = [...new Set(racines)]
    .map((racine) => [...racine].map((lettre) => ACCENTS[lettre] ?? lettre).join(''));
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})\\p{L}{0,4}(?![\\p{L}\\p{N}])`, 'giu');
}

/** Enveloppe chaque occurrence du motif dans un <mark> de la classe donnée. */
function surligner(racine, motif, classe = 'surligne') {
  const marcheur = document.createTreeWalker(racine, NodeFilter.SHOW_TEXT);
  const noeuds = [];
  while (marcheur.nextNode()) noeuds.push(marcheur.currentNode);

  for (const noeud of noeuds) {
    const texte = noeud.nodeValue;
    motif.lastIndex = 0;
    if (!motif.test(texte)) continue;
    if (noeud.parentElement.closest('.crat')) continue;
    motif.lastIndex = 0;
    const fragment = document.createDocumentFragment();
    let debut = 0;
    for (const trouve of texte.matchAll(motif)) {
      fragment.append(texte.slice(debut, trouve.index));
      const marque = document.createElement('mark');
      marque.className = classe;
      marque.textContent = trouve[0];
      fragment.append(marque);
      debut = trouve.index + trouve[0].length;
    }
    fragment.append(texte.slice(debut));
    noeud.replaceWith(fragment);
  }
}

/**
 * Ajoute au motif les formes exactes retenues par Postgres (data-mots) :
 * racines, synonymes et élargissements que la saisie ne contient pas.
 */
function motifComplet(requete, mots) {
  const base = requete && motifRequete(requete);
  const echapper = (mot) => mot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const formes = (mots ?? []).filter((mot) => mot.length >= 2).map(echapper);
  if (formes.length === 0) return base;
  const exactes = `(?<![\\p{L}\\p{N}])(?:${formes.join('|')})(?![\\p{L}\\p{N}])`;
  return new RegExp(base ? `${base.source}|${exactes}` : exactes, 'giu');
}

const motsTrouves = (() => {
  try { return JSON.parse(documents?.dataset.mots ?? '[]'); } catch { return []; }
})();

/**
 * Le passage où la recherche a trouvé le plus de termes différents (le premier
 * à égalité) : « insuffisance hépatique sévère » réunis, plutôt qu'un
 * « sévère » isolé plus haut. Termes comparés sans accents ni pluriel.
 */
function meilleurPassage(racine) {
  const forme = (texte) => texte.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[sx]$/, '');
  let meilleur = null;
  let score = 0;
  for (const bloc of racine.querySelectorAll('p, li, td, h5, h6')) {
    const marques = bloc.querySelectorAll('mark.surligne');
    if (marques.length === 0) continue;
    const distincts = new Set([...marques].map((marque) => forme(marque.textContent))).size;
    if (distincts > score) {
      score = distincts;
      meilleur = marques[0];
    }
  }
  return meilleur ?? racine.querySelector('mark.surligne');
}

const requete = new URLSearchParams(location.search).get('q');
const motif = (requete || motsTrouves.length > 0) && motifComplet(requete, motsTrouves);

if (motif && documents) {
  for (const article of documents.querySelectorAll('.document')) surligner(article, motif);
  // Premier passage surligné de la rubrique visée, au centre de l'écran.
  // Après le chargement : le navigateur saute lui-même à l'ancre une fois la
  // page chargée, ce qui annulait un défilement fait plus tôt (on restait en
  // tête de rubrique, loin du terme trouvé).
  const cible = location.hash && document.getElementById(idDeAncre(location.hash));
  const premier = cible && meilleurPassage(cible);
  if (premier) {
    const centrer = () => requestAnimationFrame(() => premier.scrollIntoView({ block: 'center' }));
    if (document.readyState === 'complete') centrer();
    else addEventListener('load', centrer, { once: true });
  }
}

// Dénomination collée : dès qu'elle touche la barre, elle prend fond et filet.
// Observée 1 px sous la barre : collée, ce pixel passe dessous et le ratio chute.
if (titreColle && hauteurBarre && 'IntersectionObserver' in window
  && getComputedStyle(titreColle).position === 'sticky') {
  let observateur = null;
  const suivre = (hauteur) => {
    titreColle.style.top = `${hauteur}px`;
    observateur?.disconnect();
    observateur = new IntersectionObserver(([entree]) => {
      titreColle.classList.toggle('colle', entree.intersectionRatio < 1);
    }, { threshold: [1], rootMargin: `-${hauteur + 1}px 0px 0px 0px` });
    observateur.observe(titreColle);
  };
  suivre(hauteurBarre);
  suiviBarre.push(suivre);
}

// Titre de rubrique collé puis replié : la rubrique se referme au-dessus de
// l'écran ; sans correction, la page reste dans le texte qui suit. On ramène
// le titre replié là où on l'a cliqué, sous la bande.
documents?.addEventListener('click', (evenement) => {
  const tete = evenement.target.closest('summary.rubrique-tete');
  const bloc = tete?.parentElement;
  if (!bloc?.open || getComputedStyle(tete).position !== 'sticky') return;
  const pose = parseFloat(getComputedStyle(tete).top);
  const haut = tete.getBoundingClientRect().top;
  const colle = Math.abs(haut - pose) < 2 && bloc.getBoundingClientRect().top < haut - 1;
  if (!colle) return;
  bloc.addEventListener('toggle', () => {
    if (!bloc.open) scrollBy(0, tete.getBoundingClientRect().top - haut);
  }, { once: true });
});

// ---------------------------------------------------------------------------
// Filtre du document, en direct : le champ sous la recherche, dans la barre,
// surligne ce qu'on tape dans le document affiché (onglet actif), déplie les
// rubriques qui le contiennent, replie les autres et compte les occurrences.
// Ce que ⌘F ne fait pas dans un document replié. Changer d'onglet le reporte
// sur le document affiché.

/** Saisie pliée : sans accents, en minuscules, un seul blanc. */
const plierSaisie = (saisie) => saisie.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');

/** Source de motif d'un texte plié : accents ignorés, un blanc vaut plusieurs. */
function sourceLitterale(plie) {
  return [...plie].map((lettre) => {
    if (/\s/.test(lettre)) return '\\s+';
    return ACCENTS[lettre] ?? lettre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('').replace(/(\\s\+)+/g, '\\s+');
}

/**
 * Motif littéral de la saisie, telle quelle : accents ignorés, un blanc vaut
 * plusieurs. Pas de racine ni de pluriel, contrairement à `motifRequete` :
 * on cherche ce qu'on tape. Null sous deux caractères.
 */
function motifLitteral(saisie) {
  const propre = plierSaisie(saisie);
  if (propre.length < 2) return null;
  return new RegExp(sourceLitterale(propre), 'giu');
}

/**
 * Expressions du document pour un mot du comptoir pris en entier
 * (« sécabilité » → « barre de cassure », « doses égales »…) ; vide sinon.
 */
function formesDuConcept(saisie, concepts) {
  const propre = plierSaisie(saisie);
  const concept = concepts.find((candidat) => candidat.mots.some((mot) => plierSaisie(mot) === propre));
  return concept?.formes ?? [];
}

/** Ce qu'on tape, plus les expressions du concept, en mots entiers. */
function motifFiltre(saisie, concepts) {
  const base = motifLitteral(saisie);
  const formes = formesDuConcept(saisie, concepts);
  if (!base || formes.length === 0) return base;
  // Les plus longues d'abord : « être divisés » avant « être divisé ».
  const alternatives = [...new Set(formes.map(plierSaisie))]
    .sort((a, b) => b.length - a.length)
    .map(sourceLitterale);
  return new RegExp(`${base.source}|(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
}

/** Retire les marques du filtre et recolle les textes qu'elles avaient coupés. */
function retirerMarques(racine) {
  for (const marque of racine.querySelectorAll('mark.filtre')) marque.replaceWith(marque.textContent);
  racine.normalize();
}

if (filtre) {
  const champ = filtre.querySelector('.filtre-champ');
  const crat = barre.querySelector('.crat');
  const liensCrat = [...(crat?.querySelectorAll('a[data-motif]') ?? [])]
    .map(lien => ({ lien, motif: new RegExp(lien.dataset.motif) }));
  const montrerCrat = () => {
    if (!crat) return;
    const texte = plierSaisie(champ.value);
    for (const { lien, motif } of liensCrat) lien.hidden = !motif.test(texte);
    for (const ligne of crat.children) ligne.hidden = !ligne.querySelector('a:not([hidden])');
    crat.hidden = !crat.querySelector('a:not([hidden])');
  };
  const compte = filtre.querySelector('.filtre-compte');
  const boutons = [...filtre.querySelectorAll('.filtre-pas')];
  const concepts = (() => {
    try { return JSON.parse(filtre.dataset.concepts ?? '[]'); } catch { return []; }
  })();

  // Le document affiché : l'onglet actif, ou le seul document.
  const corpsAffiche = () => {
    const article = panneaux.find((panneau, i) => estDocument(i) && !panneau.hidden)
      ?? documents.querySelector('.document');
    return article?.querySelector('.rubriques, .document-corps') ?? null;
  };

  // Document filtré, ses marques, l'occurrence visée, et l'ouverture de ses
  // rubriques avant le filtre, pour la rendre quand il est levé. La bande
  // signalétique est filtrée avec lui : « sécable » s'y lit avant le RCP.
  let corps = null;
  let marques = [];
  let courant = -1;
  let avant = null;

  const rubriques = () => [...corps.querySelectorAll('details.rubrique')];

  const compter = () => {
    for (const bouton of boutons) bouton.disabled = marques.length === 0;
    if (marques.length === 0) {
      compte.title = '';
      compte.textContent = motifLitteral(champ.value) ? 'Aucune occurrence' : '';
      return;
    }
    // Concept élargi : l'infobulle dit ce qui est cherché en plus du mot tapé.
    const formes = formesDuConcept(champ.value, concepts);
    compte.title = formes.length > 0 ? `Cherche aussi : ${formes.join(', ')}` : '';
    const nb = marques.length;
    const enBande = Boolean(bande?.contains(marques[0]));
    const dans = new Set(marques.map((marque) => marque.closest('details.rubrique')).filter(Boolean)).size;
    // « 1 / 71 », puis le détail, que le téléphone masque pour laisser le champ.
    const detail = document.createElement('span');
    detail.className = 'filtre-detail';
    detail.textContent = ` occurrence${nb > 1 ? 's' : ''}${dans > 1 ? ` · ${dans} rubriques` : ''}${enBande ? ' · bande' : ''}`;
    compte.replaceChildren(`${courant >= 0 ? `${courant + 1} / ` : ''}${nb}`, detail);
  };

  // Occurrence visée, cernée et centrée ; les bornes se rejoignent.
  const aller = (indice, doux) => {
    if (marques.length === 0) return;
    marques[courant]?.classList.remove('filtre-actif');
    courant = (indice + marques.length) % marques.length;
    const marque = marques[courant];
    // L’utilisateur a pu replier un chapitre entre deux occurrences.
    for (let noeud = marque.parentElement; noeud; noeud = noeud.parentElement) {
      if (noeud.matches('details.rubrique')) noeud.open = true;
    }
    marque.classList.add('filtre-actif');
    // La bande, collante, est souvent déjà à l'écran : on ne quitte pas la lecture.
    const cadre = marque.getBoundingClientRect();
    if (bande?.contains(marque) && cadre.top >= 0 && cadre.bottom <= window.innerHeight) {
      compter();
      return;
    }
    marque.scrollIntoView({ block: 'center', behavior: doux ? 'smooth' : 'auto' });
    compter();
  };

  // Retire le filtre du document filtré : marques, décomptes, ouvertures.
  const lever = () => {
    if (crat) crat.hidden = true;
    if (bande) retirerMarques(bande);
    if (corps) {
      retirerMarques(corps);
      for (const badge of corps.querySelectorAll('.filtre-nb')) badge.remove();
    }
    if (avant) {
      for (const [bloc, ouvert] of avant) bloc.open = ouvert;
      avant = null;
    }
    marques = [];
    courant = -1;
  };

  // Seuls un numéro ou un alias exact du RCP affiché déclenchent un saut.
  const alias = new Map([['poso', '4.2'], ['pharmaco', '5'], ['cinetique', '5.2']]);
  const destination = () => {
    if (!sommaire || sommaire.hidden) return null;
    const saisie = plierSaisie(champ.value);
    const numero = alias.get(saisie) ?? saisie;
    return [...sommaire.options].find(option => option.dataset.numero === numero);
  };

  const appliquer = () => {
    lever();
    corps = corpsAffiche();
    const cible = destination();
    if (cible) {
      compter();
      compte.textContent = '↵ ' + cible.dataset.numero;
      compte.title = cible.label;
      return;
    }
    const motif = motifFiltre(champ.value, concepts);
    if (!motif || !corps) {
      compter();
      return;
    }
    montrerCrat();

    avant = new Map(rubriques().map((bloc) => [bloc, bloc.open]));
    if (bande) surligner(bande, motif, 'filtre');
    surligner(corps, motif, 'filtre');
    marques = [...(bande?.querySelectorAll('mark.filtre') ?? []), ...corps.querySelectorAll('mark.filtre')];

    // Ouvertes si elles contiennent le mot, repliées sinon : la lecture se
    // concentre ; le nombre se lit dans le titre, même rubrique repliée.
    for (const bloc of rubriques()) {
      const nb = bloc.querySelectorAll('mark.filtre').length;
      bloc.open = nb > 0;
      if (nb === 0) continue;
      const badge = document.createElement('span');
      badge.className = 'filtre-nb';
      badge.textContent = String(nb);
      bloc.querySelector(':scope > summary .lab')?.append(badge);
    }

    compter();
    if (marques.length > 0) aller(0, false);
  };

  let attente = null;
  const rejoindre = (id) => {
    clearTimeout(attente);
    champ.value = '';
    lever();
    compter();
    const cible = reveler(id);
    if (!cible) return;
    // Pour la pharmacologie, donner directement à lire les deux parties.
    if (cible.dataset.numero === '5') {
      for (const enfant of cible.querySelectorAll(':scope > details.rubrique')) {
        if (['5.1', '5.2'].includes(enfant.dataset.numero)) enfant.open = true;
      }
    }
    if (location.hash !== '#' + id) location.hash = id;
    cible.scrollIntoView({ block: 'start' });
  };
  if (sommaire) {
    champ.title += ' · RCP : numéro, poso, pharmaco ou cinétique puis Entrée';
    sommaire.addEventListener('change', () => {
      const id = sommaire.value;
      sommaire.value = '';
      if (id) rejoindre(id);
    });
    acces.addEventListener('click', evenement => {
      const lien = evenement.target.closest('a');
      if (!lien || evenement.metaKey || evenement.ctrlKey || evenement.shiftKey || evenement.altKey) return;
      evenement.preventDefault();
      rejoindre(idDeAncre(lien.hash));
    });
  }
  champ.addEventListener('input', () => {
    // Un bloc à l'écran : on cherche dans un document, on y revient.
    const actif = onglets.findIndex((onglet) => onglet.getAttribute('aria-selected') === 'true');
    if (actif !== -1 && !estDocument(actif) && dernierDocument !== -1) onglets[dernierDocument].click();
    clearTimeout(attente);
    attente = setTimeout(appliquer, 120);
  });

  // Entrée : occurrence suivante ; Maj + Entrée : précédente ; Échap : filtre
  // levé, puis, champ vide, on quitte le champ (le clavier revient à la page).
  filtre.addEventListener('submit', (evenement) => evenement.preventDefault());
  champ.addEventListener('keydown', (evenement) => {
    if (evenement.key === 'Enter') {
      evenement.preventDefault();
      const cible = destination();
      if (cible) {
        rejoindre(cible.value);
        if (ordinateur) champ.focus({ preventScroll: true });
      } else aller(courant + (evenement.shiftKey ? -1 : 1), true);
    } else if (evenement.key === 'Escape' && champ.value) {
      evenement.preventDefault();
      champ.value = '';
      appliquer();
    } else if (evenement.key === 'Escape') {
      champ.blur();
    }
  });

  // Sans souris : le curseur attend dans le filtre dès l'arrivée. Sur ordinateur
  // seulement : sur téléphone, le clavier couvrirait la moitié de l'écran. Sans
  // défilement : une ancre (#rcp-8) ou un passage trouvé restent à l'écran.
  // Arrivée sur une ancre : le navigateur y saute et rend le focus à la page,
  // parfois après le chargement ; on le reprend dans la seconde qui suit, tant
  // que personne n'a pris le clavier.
  const ordinateur = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const libre = () => !document.activeElement?.matches('input, textarea, select, [contenteditable]');
  const viser = () => {
    if (libre()) champ.focus({ preventScroll: true });
  };
  if (ordinateur) {
    viser();
    if (location.hash) {
      const apres = () => {
        requestAnimationFrame(viser);
        setTimeout(viser, 300);
        setTimeout(viser, 1000);
      };
      if (document.readyState === 'complete') apres();
      else addEventListener('load', apres, { once: true });
    }
  }
  for (const bouton of boutons) {
    bouton.addEventListener('click', () => aller(courant + Number(bouton.dataset.pas), true));
  }

  // Autre document : le filtre passe au document affiché. Un bloc ne le lève pas.
  onglets.forEach((onglet, i) => {
    if (!estDocument(i)) return;
    onglet.addEventListener('click', () => {
      if (champ.value) appliquer();
    });
  });
}

// ---------------------------------------------------------------------------
// Citer : un passage copié dans un document emporte sa source (spécialité,
// document, rubrique, date, lien vers la rubrique), pour le transmettre au
// prescripteur tel quel. Hors d'un document, la copie reste celle du navigateur.

const confirmation = document.querySelector('.confirmation-copie');
let finConfirmation;
document.addEventListener('copy', (evenement) => {
  if (!evenement.clipboardData || evenement.defaultPrevented) return;
  const selection = document.getSelection();
  const texte = selection?.toString().replace(/\s+/g, ' ').trim();
  if (!texte) return;
  const element = (noeud) => (noeud?.nodeType === Node.ELEMENT_NODE ? noeud : noeud?.parentElement);
  const article = element(selection.anchorNode)?.closest('article.document');
  if (!article || element(selection.focusNode)?.closest('article.document') !== article) return;
  // Ne jamais attribuer un lien externe sélectionné au texte officiel.
  for (const lien of article.querySelectorAll('.crat')) {
    if (selection.containsNode(lien, true)) return;
  }

  const rubrique = element(selection.anchorNode).closest('details.rubrique');
  const tete = rubrique?.querySelector(':scope > summary');
  const intitule = tete
    ? `rubrique ${tete.querySelector('.num')?.textContent.trim() ?? ''} ${tete.querySelector('.lab')?.textContent.trim() ?? ''}`.replace(/\s+/g, ' ').trim()
    : null;
  const date = [...article.querySelectorAll('.document-meta span')].find((span) => /^Mis à jour/.test(span.textContent))?.textContent.trim();
  const source = [
    document.querySelector('.produit-titre')?.textContent.trim(),
    article.dataset.libelle,
    intitule,
    date && date.charAt(0).toLowerCase() + date.slice(1),
  ].filter(Boolean).join(', ');
  const lien = `${location.origin}${location.pathname}#${rubrique?.id ?? article.id}`;

  evenement.clipboardData.setData('text/plain', `« ${texte} »\n— ${source}. ${lien}`);
  evenement.preventDefault();
  if (confirmation) {
    clearTimeout(finConfirmation);
    confirmation.textContent = 'Passage copié avec sa source';
    finConfirmation = setTimeout(() => { confirmation.textContent = ''; }, 2200);
  }
});
