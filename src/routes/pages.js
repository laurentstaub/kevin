import { promisify } from 'node:util';
import { envoyerParParties } from '../progressif.js';
import { Router } from 'express';
import { config } from '../config.js';
import { dci, specialite, phrase } from '../casse.js';
import { wrap } from '../middleware.js';
import { parseQuery, isValidCis } from '../validate.js';
import { lireEtat, titre, lien } from '../etat-recherche.js';
import { iaActive, estQuestion, interpreterQuestion } from '../ia.js';
import {
  reconnaitreMedicament, reconnaitreMedicaments, normaliser, substituerHorsMarques,
} from '../reconnaissance.js';
import { chercherInteractions, estAssociation, MEDICAMENTS_MAX } from '../interactions.js';
import { lireCode, trouverParCode } from '../codes.js';
import { substituer } from '../synonymes.js';
import {
  administrationDe, filtrerDeglutition,
} from '../galenique.js';
import { getInfosSecurite } from '../securite.js';
import { dossier } from '../dossier.js';
import { getPharmacologie } from '../pharmacologie.js';
import { rubriqueDuComptoir, motDuComptoir, questionSecabilite } from '../concepts-document.js';
import { corriger } from '../correction.js';

/** Formes dites au comptoir, qui précisent le médicament plutôt que la question. */
const FORMES_COMPTOIR = new Set(['lp', 'comprime', 'comprimes', 'gelule', 'gelules', 'sirop', 'buvable', 'injectable', 'effervescent', 'suppositoire', 'suppositoires', 'collyre', 'creme', 'pommade', 'sachet', 'sachets', 'patch']);
import {
  MARQUE, origine, metaProduit, metaClasse, DESCRIPTION_ACCUEIL, NON_INDEXEES, robots, sitemap, cheminsIndexables,
} from '../referencement.js';
import {
  excipientsDe, cisDesAlternatives, filtrerAlternatives, lireSans, lienAlternatives,
} from '../excipients.js';
import {
  lireFiche, listerFiches, lireCalcul, publiee, DOSSIER_CLASSES, DOSSIER_PAGES, DOSSIER_VACCINS,
} from '../fiches.js';
import { lienSignalement } from '../signalement.js';
import { regrouperSpecialites } from '../specialites.js';
import { groupeBiologique, substitutionBiosimilaires } from '../biosimilaires.js';
import { searchMedications } from '../search.js';
import { cratProduit, cratRecherche } from '../crat.js';
import { getProduct, getVariantes } from '../products.js';
import { getAlternatives } from '../alternatives.js';
import { compterOptions } from '../substitution.js';
import {
  frise, lireCalendrier, ficheVaccin, getSpecialitesVaccins, calendrierDe, resumeTopo,
} from '../vaccins.js';
import { DOCUMENT_TYPES } from '../documents.js';
import {
  getDelivrance, getRemboursement, delivranceIndisponible, remboursementIndisponible,
} from '../delivrance.js';
import { signaletique } from '../signaletique.js';
import { getEvaluation, resumerEvaluation } from '../has.js';
import {
  chercherDansDocuments, comparerSecabilite, lireRubrique, extraitDeRubrique, rechercheAbsente, motsTrouves,
  APERCU, COLONNES, PAR_PAGE, MOLECULES_MAX, MINIMUM_CIBLE,
} from '../recherche-texte.js';
import { estImportation, referenceNationale } from '../imports.js';
import { productLinks } from '../links.js';
import {
  getClasseAtc,
  resumerClasse,
  getClassesPrincipales,
  getClasse,
  getSpecialitesDeClasse,
  getMoleculesDeClasse,
  getPortraitClasse,
  lirePortrait,
  FEUILLE,
} from '../atc.js';

function mentionsDe(pool, cis, codes) {
  return administrationDe(pool, codes).catch(err => {
    console.error('[administration] alternatives indisponibles pour', cis, err.message);
    return null;
  });
}

// Dès que les candidats sont connus, leurs profils peuvent être lus pendant
// la préparation des documents. Sous filtre « sans », attendre la sélection
// avant de lire les consignes des seules spécialités conservées.
async function preparerAlternatives(pool, cis, sans) {
  const alternatives = await getAlternatives(pool, cis).catch(err => {
    console.error('[substitution] alternatives indisponibles pour', cis, err.message);
    return { categories: [], groupe: null, indisponible: true };
  });
  const codes = cisDesAlternatives(alternatives.categories);
  const [profils, mentions] = await Promise.all([
    excipientsDe(pool, codes).catch(err => {
      console.error('[excipients] alternatives indisponibles pour', cis, err.message);
      return null;
    }),
    sans.length ? null : mentionsDe(pool, cis, codes),
  ]);
  return { alternatives, profils, mentions };
}

/** Panne de la recherche dans les documents, distincte d'une absence de résultats. */
function messagePanne(err) {
  console.error('[recherche] plein texte indisponible :', err.message);
  return rechercheAbsente(err)
    ? 'La recherche dans les documents n’est pas encore installée sur cette base '
      + '— exécuter « npm run db:recherche ».'
    : 'La recherche dans les documents est momentanément indisponible.';
}

/** Adresse de la page Interactions : un paramètre `m` par médicament, dans l'ordre de la saisie. */
export function lienInteractions(elements, corrige = null) {
  const params = new URLSearchParams(elements.map((nom) => ['m', nom]));
  if (corrige) params.set('corrige', corrige);
  return `/interactions?${params}`;
}

export function pageRoutes(pool) {
  const router = Router();

  // Référencement : résultats et extraits hors index ; ailleurs, l'adresse
  // canonique sans paramètres (« ?q= », « ?sans= » ne font pas d'autres pages).
  router.use((req, res, next) => {
    if (NON_INDEXEES.some((chemin) => req.path.startsWith(chemin))) res.locals.noindex = true;
    else res.locals.canonique = `${origine(req)}${req.path}`;
    next();
  });

  /** Fiche ou chapeau non relu : visible en développement seulement. */
  const visible = (fiche) => config.env !== 'production' || publiee(fiche);

  /** Pages du site : adresse → fichier de pages/. Même règle de publication que les fiches. */
  const PAGES = { '/pourquoi': 'pourquoi-medipile', '/mentions-legales': 'mentions-legales' };

  // Pied de page : les pages publiées (toutes en développement) et le contact.
  router.use((req, res, next) => {
    res.locals.pied = {
      pages: Object.entries(PAGES)
        .map(([adresse, slug]) => ({ adresse, page: lireFiche(slug, DOSSIER_PAGES) }))
        .filter(({ page }) => page && visible(page))
        .map(({ adresse, page }) => ({ adresse, titre: page.meta.titre ?? page.slug })),
      contact: config.contact,
    };
    next();
  });

  // L'accueil et le menu ATC restent utilisables si la liste est indisponible.
  const classesPrincipales = () => getClassesPrincipales(pool).catch((err) => {
    console.error('[atc] classes principales indisponibles :', err.message);
    return [];
  });

  router.get(
    '/',
    wrap(async (req, res) => {
      const classes = await classesPrincipales();
      res.render('search_page', {
        etat: lireEtat({}, 'nom'),
        title: titre(lireEtat({}, 'nom')),
        description: DESCRIPTION_ACCUEIL,
        ia: iaActive(),
        query: '', filter: 'all', results: null, classes,
        colonnes: COLONNES,
        // Entrée vers la frise : version du calendrier et nombre de lignes.
        calendrier: (({ source, vaccins }) => ({ version: source.version, vaccins: vaccins.length }))(lireCalendrier()),
      });
    }),
  );

  /**
   * Parcours par classe thérapeutique. Le code ATC est validé contre la base :
   * une chaîne bien formée peut ne désigner aucune classe.
   */
  router.get(
    '/classe/:code',
    wrap(async (req, res, next) => {
      const code = String(req.params.code ?? '').toUpperCase();
      if (!/^[A-Z][0-9A-Z]{0,6}$/.test(code)) return next();

      const classe = await getClasse(pool, code);
      if (!classe) return next();

      // Spécialités listées à la feuille seulement : plus haut, la liste serait tronquée.
      const feuille = classe.level === FEUILLE || classe.enfants.length === 0;

      // Enfants déjà au niveau molécule (ex. J05AF) : pas de seconde liste.
      const enfantsMolecules = classe.enfants[0]?.level === FEUILLE;

      const [specialitesListe, molecules, portrait, pharmacologie, classes] = await Promise.all([
        feuille ? getSpecialitesDeClasse(pool, code, classe.label) : [],
        feuille || enfantsMolecules ? [] : getMoleculesDeClasse(pool, code),
        // Facultatif : son absence ne doit pas bloquer la page.
        getPortraitClasse(pool, code).catch((err) => {
          console.error('[atc] portrait indisponible pour', code, err.message);
          return null;
        }),
        // Molécule seulement : la 5.1 et la 5.2 du RCP d'une spécialité de référence.
        classe.level === FEUILLE
          ? getPharmacologie(pool, code).catch((err) => {
            console.error('[pharmacologie] indisponible pour', code, err.message);
            return null;
          })
          : null,
        classesPrincipales(),
      ]);

      // Chapeau signé facultatif : fiches/classes/<code>.md.
      const chapeau = lireFiche(code.toLowerCase(), DOSSIER_CLASSES);

      const commercialisees = specialitesListe.filter((sp) => sp.commercialise);
      const references = [...new Set(commercialisees.map(sp => groupeBiologique(sp.denomination))
        .filter(groupe => groupe?.inscritArrete).map(groupe => groupe.reference))];
      const substitution = references.length ? { ...substitutionBiosimilaires(), references } : null;
      res.render('classe', {
        ...metaClasse({ code, libelle: phrase(classe.label), molecule: feuille, specialites: commercialisees.length }),
        canonique: `${origine(req)}/classe/${code}`,
        substitution,
        classe, feuille, molecules, pharmacologie, classes,
        commercialisees: regrouperSpecialites(commercialisees),
        retirees: regrouperSpecialites(specialitesListe.filter((sp) => !sp.commercialise)),
        portrait: lirePortrait(portrait),
        chapeau: chapeau && visible(chapeau) ? chapeau : null,
      });
    }),
  );

  /**
   * La spécialité qu'un nom désigne d'abord (« doliprane » → Doliprane 1000 mg,
   * comprimé) : commercialisée, dénomination qui commence par le nom, la plus courte.
   */
  const specialiteDeReference = async (nom) => {
    const { rows } = await pool.query(
      `SELECT code_cis FROM dbpm.cis_bdpm
       WHERE public.f_unaccent(lower(denomination_medicament)) LIKE $1 || '%'
       ORDER BY (etat_commercialisation ILIKE 'commercialis%') DESC, length(denomination_medicament), denomination_medicament
       LIMIT 1`,
      [String(nom).trim()],
    );
    return rows[0]?.code_cis ?? null;
  };

  /**
   * Médicament et mots, sans l'IA (« oxycodone LP écraser ») : la forme
   * rejoint le filtre du médicament, le mot du comptoir devient la requête,
   * et sa rubrique la rubrique lue.
   */
  const sansIa = (reconnu) => {
    const mots = reconnu.reste.split(/\s+/).filter(Boolean);
    const formes = mots.filter((mot) => FORMES_COMPTOIR.has(normaliser(mot)));
    const reste = mots.filter((mot) => !formes.includes(mot)).join(' ') || reconnu.reste;
    const rubrique = rubriqueDuComptoir(reste);
    return {
      requete: (rubrique && motDuComptoir(reste)) || reste,
      molecule: [reconnu.molecule, ...formes.map(normaliser)].join(' '),
      rubrique,
    };
  };

  /**
   * Faute de frappe (« poso macogol ») : la même recherche, corrigée, avec la
   * saisie d'origine dans l'URL pour l'annoncer et la proposer telle quelle.
   * Jamais deux fois, jamais pour une saisie « tel quel ».
   * @returns {Promise<string|null>} l'adresse corrigée
   */
  const corrigerSaisie = async (etat, saisie) => {
    if (etat.brut || etat.corrige || etat.molecule || etat.question) return null;
    const correction = await corriger(pool, saisie).catch((err) => {
      console.error('[correction] indisponible :', err.message);
      return null;
    });
    return correction ? lien({ ...etat, requete: correction.texte }, { corrige: saisie }) : null;
  };

  /** L'IA traduit une question en critères ; null si elle est absente ou échoue. */
  const interpreter = async (texte) => {
    if (!iaActive() || !estQuestion(texte)) return null;
    return interpreterQuestion(texte).catch((err) => {
      console.error('[ia] interprétation indisponible :', err.message);
      return null;
    });
  };

  /**
   * Où envoyer une saisie : la base d'abord, l'IA ensuite.
   * - médicament + reste court (« paracetamol allaitement ») → documents du médicament ;
   * - médicament + reste en forme de question (« une femme qui allaite peut-elle
   *   prendre de l'aspirine ») → l'IA traduit le reste, la base garde la molécule ;
   * - nom seul (« doliprane 1000 mg ») → recherche par nom, jamais l'IA ;
   * - aucun médicament et allure de question → l'IA interprète tout ;
   * - sinon la recherche habituelle (null).
   * Toujours une redirection vers la recherche explicite : URL partageable, filtres retirables.
   * @returns {Promise<{ url: string }|null>}
   */
  const orienter = async (etat, saisie) => {
    // Plusieurs médicaments nommés séparément : leurs interactions. Les
    // substances d'une association commercialisée désignent ce produit.
    const plusieurs = await reconnaitreMedicaments(pool, saisie).catch((err) => {
      console.error('[interactions] reconnaissance indisponible :', err.message);
      return null;
    });
    if (plusieurs && !(await estAssociation(pool, plusieurs).catch(() => true))) {
      return { url: lienInteractions(plusieurs, etat.corrige) };
    }

    const documents = (changements) => ({ url: lien({ ...etat, mode: 'documents' }, { question: saisie, ...changements }) });
    const reconnu = await reconnaitreMedicament(pool, saisie).catch((err) => {
      console.error('[recherche] reconnaissance indisponible :', err.message);
      return null;
    });
    // « Doliprane sans lactose » : les alternatives de la spécialité, filtrées.
    const sansExcipient = /^sans\s+(\S+)$/.exec(reconnu?.reste ?? '');
    const sans = sansExcipient ? lireSans(normaliser(sansExcipient[1]).replace(/s$/, '')) : [];
    if (sans.length) {
      const cis = await specialiteDeReference(reconnu.molecule).catch(() => null);
      if (cis) return { url: `/product/${cis}${lienAlternatives(sans, false)}` };
    }
    if (reconnu?.reste) {
      const local = sansIa(reconnu);
      if (questionSecabilite(local.requete) && !local.rubrique) {
        return documents({ ...local, requete: 'sécabilité' });
      }
      // La question entière, pas son reste : « prendre le Lévothyrox ? » privé du
      // nom laisse « prendre le », deux mots sans point d'interrogation, qui ne
      // passeraient plus pour une question. La molécule reste celle de la base.
      const criteres = await interpreter(saisie);
      // La rubrique de l'IA, sinon celle des mots du comptoir : la page lit alors
      // cette rubrique pour chaque forme du médicament.
      return criteres
        ? documents({
          requete: criteres.mots, rubrique: criteres.rubrique ?? rubriqueDuComptoir(saisie), molecule: reconnu.molecule, ia: '1',
        })
        : documents(local);
    }
    if (reconnu) return null;
    const criteres = await interpreter(saisie);
    if (criteres) {
      return documents({ requete: criteres.mots, rubrique: criteres.rubrique, molecule: criteres.molecule, ia: '1' });
    }
    // Question sans réponse de l'IA : les documents tout de même, texte tel quel.
    // `question` posé : sans lui, /documents réorienterait vers lui-même, sans fin.
    return iaActive() && estQuestion(saisie) ? documents({}) : null;
  };

  // Recherche depuis la barre d'adresse du navigateur (OpenSearch) : « kevin »
  // puis Tab, ou moteur ajouté. L'adresse doit être absolue ; derrière le
  // proxy de Heroku, le protocole vient de X-Forwarded-Proto ; PUBLIC_URL prime.
  router.get('/opensearch.xml', (req, res) => {
    const base = origine(req);
    res.type('application/opensearchdescription+xml').set('Cache-Control', 'public, max-age=86400').send(
      '<?xml version="1.0" encoding="UTF-8"?>\n'
      + '<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">'
      + `<ShortName>${MARQUE}</ShortName>`
      + '<Description>Médicaments de la BDPM : nom, principe actif, expression dans les RCP</Description>'
      + '<InputEncoding>UTF-8</InputEncoding>'
      + `<Image height="16" width="16" type="image/x-icon">${encodeURI(base)}/favicon.ico</Image>`
      + `<Url type="text/html" method="get" template="${encodeURI(base)}/search?q={searchTerms}"/>`
      + '</OpenSearchDescription>',
    );
  });

  router.get('/robots.txt', (req, res) => {
    res.type('text/plain').set('Cache-Control', 'public, max-age=86400').send(robots(origine(req)));
  });

  // Une fois par jour au plus : la BDPM change une fois par mois.
  let cheminsEnCache = null;
  router.get(
    '/sitemap.xml',
    wrap(async (req, res) => {
      if (!cheminsEnCache || Date.now() - cheminsEnCache.depuis > 86_400_000) {
        const fiches = listerFiches().filter(publiee).map((fiche) => fiche.slug);
        // Pages du site publiées : « Pourquoi Médipile » est une page qu'on cherche.
        const pages = Object.entries(PAGES)
          .filter(([, slug]) => publiee(lireFiche(slug, DOSSIER_PAGES)))
          .map(([adresse]) => adresse);
        const chemins = await cheminsIndexables(pool, fiches);
        // Calendrier vaccinal : la frise et une page par ligne.
        const vaccins = ['/vaccins', ...lireCalendrier().vaccins.map((vaccin) => `/vaccins/${vaccin.id}`)];
        cheminsEnCache = { depuis: Date.now(), chemins: [chemins[0], ...pages, ...vaccins, ...chemins.slice(1)] };
      }
      res.type('application/xml').set('Cache-Control', 'public, max-age=86400').send(sitemap(origine(req), cheminsEnCache.chemins));
    }),
  );

  router.get(
    '/search',
    wrap(async (req, res) => {
      // Les gabarits reçoivent l'état au lieu de recomposer les URL.
      const etat = lireEtat(req.query, 'nom');
      const query = parseQuery(req.query.q);
      const filter = etat.filtre;

      if (!query.raw) return res.redirect('/');

      // Code de boîte (CIP, Datamatrix) : la fiche directement. Inconnu de la
      // BDPM, la recherche habituelle le dira introuvable.
      const code = lireCode(String(req.query.q).slice(0, 200));
      if (code) {
        const cis = await trouverParCode(pool, code).catch((err) => {
          console.error('[code] recherche par code indisponible :', err.message);
          return null;
        });
        if (cis) return res.redirect(`/product/${cis}`);
      }

      if (!query.tooShort) {
        const corrigee = await corrigerSaisie(etat, query.raw);
        if (corrigee) return res.redirect(corrigee);
      }

      // Médicament reconnu ou question interprétée → les documents, par redirection.
      if (!etat.brut && !query.tooShort) {
        const sens = await orienter(etat, query.raw);
        if (sens) return res.redirect(sens.url);
      }

      if (query.tooShort) {
        return res.render('search_page', {
          etat,
          title: titre(etat),
          query: query.raw,
          filter,
          results: null,
          colonnes: COLONNES,
          notice: `Saisissez au moins ${config.search.minLength} caractères.`,
        });
      }

      // Les deux recherches démarrent ensemble. Dès qu'il y a des
      // spécialités, le navigateur peut les afficher sans attendre le RCP.
      const apercu = chercherDansDocuments(pool, query.raw, { limite: APERCU })
        .then(documents => ({ documents }), err => ({ panne: messagePanne(err) }));
      const results = await searchMedications(pool, query, filter);
      const page = { etat, title: titre(etat), query: query.raw, filter, results, colonnes: COLONNES };
      if (!results.total || req.method === 'HEAD') {
        return res.render('search_page', { ...page, ...await apercu });
      }

      const rendre = promisify(res.render.bind(res));
      const html = await rendre('search_page', { ...page, progressif: true });
      const borne = '<!-- apercu-documents-->';
      const index = html.indexOf(borne);
      if (index === -1) return res.render('search_page', { ...page, ...await apercu });
      await envoyerParParties(req, res, html.slice(0, index), async () => {
        const fragment = await rendre('_apercu', { ...page, ...await apercu })
          .catch(() => '<p class="section-meta">Aperçu documentaire indisponible.</p>');
        return fragment + html.slice(index + borne.length);
      });
    }),
  );

  /**
   * Interactions entre médicaments, deux à cinq : `?m=kardegic&m=previscan`.
   * Chaque nom est normalisé comme à la reconnaissance ; un nom inconnu est dit.
   */
  router.get(
    '/interactions',
    wrap(async (req, res) => {
      // `m` : un médicament par paramètre ; `avec` : la saisie du champ de la
      // rubrique 4.5 de la fiche, plusieurs noms séparés par des virgules ou des « + ».
      // Sans séparateur (« kardegic previscan »), la reconnaissance de la
      // recherche coupe la saisie ; les noms courants passent en substance.
      // « aspirine upsa » reste la spécialité ; « aspirine » seule devient la substance.
      const saisies = (await Promise.all([req.query.avec].flat()
        .flatMap((saisie) => String(saisie ?? '').slice(0, 200).split(/[,;+/]/))
        .map((saisie) => substituerHorsMarques(pool, saisie).catch(() => substituer(saisie)))))
        .filter((saisie) => saisie.trim());
      const decoupees = await Promise.all(saisies.map(async (saisie) => (
        await reconnaitreMedicaments(pool, saisie).catch(() => null)) ?? [saisie]));
      const bruts = [[req.query.m].flat(), decoupees.flat()].flat()
        .filter((nom) => typeof nom === 'string');
      const elements = [...new Set(bruts
        .map((nom) => nom.slice(0, 60).split(/\s+/).map(normaliser).filter(Boolean).join(' '))
        .filter(Boolean))];
      if (elements.length > MEDICAMENTS_MAX) {
        return res.status(422).render('interactions', {
          title: 'Trop de médicaments · Médipile',
          saisie: bruts.join(' + '),
          depassement: { nombre: elements.length, maximum: MEDICAMENTS_MAX },
        });
      }
      if (elements.length < 2) {
        // Depuis la 4.5 de la fiche, champ vide ou illisible : retour à la fiche.
        const cis = elements.find((element) => /^\d{8}$/.test(element));
        return res.redirect(cis ? `/product/${cis}` : '/');
      }

      const resultat = await chercherInteractions(pool, elements);
      const noms = resultat.medicaments.map((med) => med.libelle);
      return res.render('interactions', {
        title: `${noms.join(' × ') || 'Interactions'} · Interactions · ${MARQUE}`,
        // Les noms affichés, pas les codes : la barre se resoumet telle quelle.
        saisie: noms.join(' + ') || elements.join(' '),
        resultat,
        corrige: String(req.query.corrige ?? '').slice(0, 200) || null,
      });
    }),
  );

  /** Recherche plein texte, vue complète, avec son propre filtre par rubrique. */
  router.get(
    '/documents',
    wrap(async (req, res) => {
      const etat = lireEtat(req.query, 'documents');
      // Dans les documents d'un seul médicament, un terme de deux lettres
      // (« olanzapine QT » → « QT ») est précis et la recherche reste petite.
      // Sur toute la base, le minimum habituel évite de tout ramener.
      const minimum = etat.molecule ? MINIMUM_CIBLE : config.search.minLength;
      const query = parseQuery(req.query.q, { minLength: minimum });
      const { rubrique, page } = etat;

      if (!query.raw) return res.redirect('/');

      // Saisie brute (ni déjà réorientée, ni « tel quel ») : la base reconnaît
      // un médicament, ou l'IA traduit la question en critères. Dans les deux
      // cas, redirection vers la recherche explicite (URL partageable, filtres
      // retirables) ; `question` présent : déjà fait, jamais deux fois.
      if (!etat.molecule && !etat.question && !etat.brut && !query.tooShort) {
        const corrigee = await corrigerSaisie(etat, query.raw);
        if (corrigee) return res.redirect(corrigee);
        const sens = await orienter(etat, query.raw);
        if (sens) return res.redirect(sens.url);
      }

      let panne = null;
      const vide = { resultats: [], total: 0, borne: false, decalage: 0, suite: false };
      const premiere = () => res.redirect(lien(etat, { page: 1 }));
      if (!Number.isSafeInteger((page - 1) * PAR_PAGE)) return premiere();
      if (etat.molecule && !rubrique && !etat.brut && questionSecabilite(query.raw)) {
        const comparaison = await comparerSecabilite(pool, etat.molecule, page, etat.question).catch((err) => {
          panne = messagePanne(err);
          return null;
        });
        if (page > 1 && comparaison && !comparaison.lignes.length) return premiere();
        return res.render('documents', {
          etat, title: titre(etat), query: query.raw, rubrique, page, parPage: PAR_PAGE,
          comparaison, documents: vide, panne, notice: null,
        });
      }
      if ((page - 1) * PAR_PAGE >= MOLECULES_MAX) return premiere();
      const chercher = (phrases) => chercherDansDocuments(pool, query.raw, {
        rubrique, molecule: etat.molecule, phrases, limite: PAR_PAGE, decalage: (page - 1) * PAR_PAGE,
      });
      // Recherche ciblée (médicament, question, rubrique) : la molécule et ses phrases.
      // Transversale (« QT ») : une ligne par molécule, les rubriques en colonnes.
      const ciblee = Boolean(etat.molecule || etat.question || rubrique);
      // Médicament et rubrique : la rubrique de ses spécialités, rédaction par
      // rédaction, que la requête y figure ou non (« Comprimé. », « Rubrique vide »).
      const lire = Boolean(etat.molecule && rubrique && !query.tooShort && page === 1);
      const [documents, lecture] = await Promise.all([
        query.tooShort
          ? vide
          : chercher(ciblee).catch((err) => {
            panne = messagePanne(err);
            return vide;
          }),
        lire
          ? lireRubrique(pool, { molecule: etat.molecule, rubrique, requete: query.raw }).catch((err) => {
            console.error('[documents] lecture de rubrique indisponible :', err.message);
            return null;
          })
          : null,
      ]);

      // Une page vide ne dit rien du contenu des pages précédentes.
      if (page > 1 && !panne && !documents.resultats.length) return premiere();

      // Rubrique choisie par l'IA et vide : elle s'est trompée de rubrique, pas de
      // question. Même recherche sur tout le document, URL honnête. Sauf produit
      // nommé : sa rubrique lue, même muette, répond.
      if (etat.ia && rubrique && !lecture && !panne && documents.total === 0 && documents.resultats.length === 0) {
        return res.redirect(lien(etat, { rubrique: null }));
      }

      let crat = [];
      if (etat.molecule && page === 1 && !panne && (!rubrique || rubrique === '4.6')) {
        const cis = lecture?.cis ?? documents.cis ?? [];
        crat = await cratRecherche(pool, [query.raw, etat.question].join(' '), cis).catch(err => {
          console.error('[documents] liens CRAT indisponibles', err.message);
          return [];
        });
      }
      res.render('documents', {
        crat,
        etat,
        title: titre(etat),
        query: query.raw,
        rubrique,
        ciblee,
        documents,
        lecture,
        page,
        colonnes: COLONNES,
        parPage: PAR_PAGE,
        panne,
        notice: query.tooShort
          ? `Saisissez au moins ${minimum} caractères.`
          : null,
      });
    }),
  );

  for (const [adresse, slug] of Object.entries(PAGES)) {
    router.get(
      adresse,
      wrap(async (req, res, next) => {
        const page = lireFiche(slug, DOSSIER_PAGES);
        if (!page || !visible(page)) return next();
        return res.render('fiche', {
          title: `${page.meta.titre ?? slug} · ${MARQUE}`,
          fiche: page,
          calcul: null,
          brouillon: !publiee(page),
          aCompleter: page.aCompleter,
        });
      }),
    );
  }

  /** Fiches thématiques. Non relue : brouillon en développement, absente en production. */

  /** Calendrier vaccinal : frise de la population générale, rendue côté serveur. */
  router.get(
    '/vaccins',
    wrap(async (req, res) => {
      const calendrier = frise(lireCalendrier());
      res.render('vaccins', {
        title: `Calendrier vaccinal · ${MARQUE}`,
        description: 'Calendrier des vaccinations en France, de la naissance à 85 ans et plus, transcrit des tableaux du ministère chargé de la santé.',
        // ?statut=obligatoire|recommande : le choix arrive coché, le filtre (CSS)
        // s'applique dès l'affichage. Toute autre valeur : tous les statuts.
        statut: ['obligatoire', 'recommande'].includes(req.query.statut) ? req.query.statut : 'tous',
        ...calendrier,
        // Sous la frise, chaque vaccin : la maladie en quelques lignes, tirée de
        // sa fiche signée quand elle est publiée, et le lien vers la fiche.
        resumes: calendrier.lignes.map((ligne) => {
          const topo = lireFiche(ligne.id, DOSSIER_VACCINS);
          return {
            id: ligne.id,
            nom: ligne.nom,
            resume: topo && visible(topo) ? resumeTopo(topo, `/vaccins/${ligne.id}`) : '',
          };
        }),
      });
    }),
  );

  /**
   * Fiche d'un vaccin : recommandations du calendrier et spécialités
   * commercialisées qui protègent contre la maladie (vaccins combinés compris).
   */
  router.get(
    '/vaccins/:id',
    wrap(async (req, res, next) => {
      const id = String(req.params.id ?? '');
      if (!/^[a-z]{2,12}$/.test(id)) return next();
      const calendrier = lireCalendrier();
      if (!calendrier.vaccins.some((vaccin) => vaccin.id === id)) return next();
      const fiche = ficheVaccin(calendrier, id, await getSpecialitesVaccins(pool));
      // La maladie et le vaccin : texte signé, facultatif, publié une fois relu.
      const topo = lireFiche(id, DOSSIER_VACCINS);
      res.render('vaccin', {
        topo: topo && visible(topo) ? topo : null,
        title: `${fiche.ligne.nom} · Calendrier vaccinal · ${MARQUE}`,
        description: `Vaccination contre : ${fiche.ligne.nom}. Recommandations du calendrier des vaccinations et spécialités commercialisées.`,
        ...fiche,
      });
    }),
  );

  router.get(
    '/fiches',
    wrap(async (req, res) => {
      const fiches = listerFiches().filter(visible);
      res.render('fiches', { title: `Fiches · ${MARQUE}`, fiches });
    }),
  );

  router.get(
    '/fiches/:slug',
    wrap(async (req, res, next) => {
      const fiche = lireFiche(req.params.slug);
      if (!fiche || !visible(fiche)) return next();
      return res.render('fiche', {
        title: `${fiche.meta.titre ?? fiche.slug} · ${MARQUE}`,
        fiche,
        calcul: lireCalcul(fiche.slug),
        brouillon: !publiee(fiche),
      });
    }),
  );

  /**
   * Extrait d'une rubrique pour l'aperçu au survol, calculé à la demande :
   * `ts_headline` sur toute la page ferait passer la recherche de 20 à 170 ms.
   */
  router.get(
    '/extrait',
    wrap(async (req, res) => {
      const trouvaille = await extraitDeRubrique(pool, {
        cis: req.query.cis,
        type: req.query.type,
        position: req.query.position,
        requete: req.query.q,
      }).catch((err) => {
        console.error('[extrait] indisponible :', err.message);
        return null;
      });

      if (!trouvaille) return res.status(404).json({ erreur: 'introuvable' });
      // Stable tant que le découpage ne change pas.
      res.set('Cache-Control', 'private, max-age=300');
      return res.json(trouvaille);
    }),
  );

  router.get(
    '/product/:id',
    wrap(async (req, res, next) => {
      const cis = req.params.id;
      if (!isValidCis(cis)) return next();

      const product = await getProduct(pool, cis, { composition: true });
      if (!product) return next();

      const sans = lireSans(req.query.sans ?? '');
      const [
        selection, variantes, fiche, delivrance, remboursement, classeAtc, evaluation, trouves, securite,
      ] = await Promise.all([
        preparerAlternatives(pool, cis, sans),
        getVariantes(pool, cis).catch((err) => {
          console.error('[variantes] indisponibles pour', cis, err.message);
          return [];
        }),
        dossier(pool, cis, product),
        getDelivrance(pool, cis).catch((err) => {
          // Panne signalée comme telle : une liste vide se lirait « Sans ordonnance ».
          console.error('[délivrance] indisponible pour', cis, err.message);
          return delivranceIndisponible();
        }),
        // Absence normale (`null`) : seules 672 spécialités sont concernées. Une panne
        // se signale : `null` laisserait croire la prise en charge sans restriction.
        getRemboursement(pool, cis).catch((err) => {
          console.error('[remboursement] indisponible pour', cis, err.message);
          return remboursementIndisponible();
        }),
        // Absence normale : 36,5 % des spécialités n'ont pas de classe ATC.
        getClasseAtc(pool, cis).catch((err) => {
          console.error('[atc] classe indisponible pour', cis, err.message);
          return [];
        }),
        // Absence normale (`[]`) : beaucoup de spécialités n'ont pas d'avis de la
        // Commission. Panne : `null`, sinon la bande dirait « Pas d'avis HAS ».
        getEvaluation(pool, cis).catch((err) => {
          console.error('[has] évaluation indisponible pour', cis, err.message);
          return null;
        }),
        // Venu de « Dans les documents » : les mots que la recherche a réellement trouvés.
        typeof req.query.q === 'string' && req.query.q.trim()
          ? motsTrouves(pool, cis, req.query.q.slice(0, 200)).catch((err) => {
            console.error('[surlignage] mots indisponibles pour', cis, err.message);
            return [];
          })
          : [],
        // Panne : `null`, sinon l'absence de bloc se lirait « aucune information ».
        getInfosSecurite(pool, cis).catch((err) => {
          console.error('[sécurité] informations indisponibles pour', cis, err.message);
          return null;
        }),
      ]);

      const { documents, secabilite, excipients, administration, comptoir } = fiche;
      const { alternatives, profils } = selection;

      // Importation parallèle sans RCP ni notice : emprunter ceux de la spécialité française.
      const importation = estImportation(product.type_procedure_amm);
      let reference = null;

      if (importation && documents.every((doc) => doc.rubriques.length === 0)) {
        reference = await referenceNationale(pool, cis, product.denomination_medicament).catch(
          (err) => {
            console.error('[importation] référence introuvable pour', cis, err.message);
            return null;
          },
        );
      }

      if (reference) {
        const emprunt = await dossier(pool, reference.id);
        documents.push(
          ...emprunt.documents
            .filter((doc) => doc.rubriques.length > 0)
            .map((doc) => ({ ...doc, emprunte: reference })),
        );
      }

      // Le document le plus substantiel en premier.
      documents.sort((a, b) => DOCUMENT_TYPES.indexOf(a.type) - DOCUMENT_TYPES.indexOf(b.type));
      const hasDocuments = documents.length > 0;

      const resumeAtc = resumerClasse(classeAtc);
      // Vaccins et anticorps (J07, J06BD) : lignes du calendrier vaccinal et âges
      // où le calendrier cite la spécialité. Panne : la ligne se tait.
      const estVaccin = (classeAtc ?? []).some((niveau) => /^(J07|J06BD)/.test(niveau.code ?? ''));
      const calendrierVaccinal = estVaccin
        ? await getSpecialitesVaccins(pool)
          .then((liste) => calendrierDe(lireCalendrier(), cis, liste))
          .catch((err) => {
            console.error('[vaccins] calendrier indisponible pour', cis, err.message);
            return [];
          })
        : [];
      const genericGroup = alternatives.groupe;
      const deglutitionDemandee = req.query.deglutition === '1';
      const parExcipient = profils
        ? filtrerAlternatives(alternatives.categories, profils, sans,
          new Set((excipients?.presents ?? []).map((present) => present.id)), product.voies_administration)
        : null;

      // Appliquer aussi le second filtre aux compositions à vérifier, sans les
      // compter comme des résultats « sans ».
      const categoriesFiltrees = [...(parExcipient?.categories ?? alternatives.categories)];
      if (parExcipient?.aVerifier.length) {
        categoriesFiltrees.push({ cle: 'A_VERIFIER', lignes: parExcipient.aVerifier });
      }
      const mentions = sans.length
        ? await mentionsDe(pool, cis, cisDesAlternatives(categoriesFiltrees))
        : selection.mentions;
      const deglutition = mentions ? filtrerDeglutition(categoriesFiltrees, mentions, deglutitionDemandee) : null;
      const filtreIndisponible = Boolean(alternatives.indisponible || (sans.length && !profils)
        || (deglutitionDemandee && !mentions));
      const resultats = filtreIndisponible ? [] : (deglutition?.categories ?? categoriesFiltrees);
      const aVerifier = resultats.find((cat) => cat.cle === 'A_VERIFIER')?.lignes ?? [];
      const categories = resultats.filter((cat) => cat.cle !== 'A_VERIFIER');
      const optionsAlternatives = compterOptions(categories);

      // Cases fixes sous le titre, condensées en seconde ligne de la barre au défilement.
      const bande = signaletique(product, delivrance, genericGroup, importation,
        resumerEvaluation(evaluation), optionsAlternatives, secabilite, administration, comptoir);
      res.render('product', {
        // Un courriel préparé par rubrique : spécialité, document, numéro, adresse.
        signaler: (entree) => lienSignalement({
          cis,
          denomination: product.denomination_medicament,
          type: entree.id.slice(0, entree.id.lastIndexOf('-')),
          numero: entree.numero,
          libelle: entree.libelle?.trim(),
          adresse: `${origine(req)}/product/${cis}#${entree.id}`,
        }),
        // Titre et description pour les moteurs : le nom, puis ce que la bande dit.
        ...metaProduit({
          nom: specialite(product.denomination_medicament),
          substances: product.active_ingredients ? dci(product.active_ingredients) : null,
          titulaire: product.titulaires,
          // Prix, avis HAS et alternatives tiennent mal en 160 caractères ; la
          // liste, la forme et le comptoir répondent à « X grossesse », « X sécable ».
          valeurs: bande.filter((cas) => !['prix', 'has', 'generique'].includes(cas.cle)).map((cas) => cas.valeur),
        }),
        product,
        crat: cratProduit(product),
        signaletique: bande,
        securite,
        optionsAlternatives,
        // Sous-classe ATC (5 caractères) des alternatives de classe : nommée et liée.
        sousClasseAtc: (classeAtc ?? []).find((niveau) => niveau.code?.length === 5) ?? null,
        evaluation,
        motsTrouves: trouves,
        importation,
        reference,
        alternatives: { ...alternatives, categories, aVerifier, filtreIndisponible, filtreDemande: sans.length > 0 || deglutitionDemandee },
        parExcipient: filtreIndisponible ? null : parExcipient,
        deglutition: filtreIndisponible ? null : deglutition,
        lienAlternatives,
        variantes,
        remboursement,
        resumeAtc,
        calendrierVaccinal,
        genericGroup,
        documents,
        hasDocuments,
        delivrance,
        // Meddispar ne recense que les spécialités à dispensation particulière.
        links: productLinks(product, {
          // Conditions inconnues : le lien reste proposé, faute de savoir.
          dispensationParticuliere: delivrance.indisponible || delivrance.groupes.length > 0,
        }),
      });
    }),
  );

  return router;
}
