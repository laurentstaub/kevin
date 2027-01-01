import { STYLO } from './presentations-pdf.js';
import { titreAmgevita } from './amgevita.js';
import { createHash } from 'node:crypto';
import { detaguer, splitDocument, PARSER_VERSION } from './split.js';
import { sanitizeDocument } from './sanitize.js';
import { verifierRcpPdf, avecContenu } from './controle-pdf.js';
import { pdfEnDocuments } from './pdf.js';
import { deaccent } from './text.js';

// Même format que build-sections et build-pdf-sections.
export const empreinte = contenu => createHash('sha1').update(contenu).digest('hex');
export const VERSION_PDF = PARSER_VERSION * 100 + 1;
const identite = nom => deaccent(nom.toLowerCase())
  .replaceAll('≥', 'superieur ou egal a').replaceAll('≤', 'inferieur ou egal a')
  .replace(/\bl\.p\.(?=\s|$)/g, 'lp').replace(/[^a-z0-9.,%/]+/g, '').replace(/,(?!\d)/g, '')
  .replace(/comprimespellicules/g, 'comprimepellicule').replace(/\.$/, '');

// Sur la fiche BDPM, chaque document est un HTML autonome dans la page.
// Les sommaires externes, modales et renvois DSFR ne font pas partie du texte.
export function extrairePaire(page, nom) {
  const paire = {};
  for (const bloc of page.matchAll(/<title>\s*(Résumé des Caractéristiques du Produit|Notice patient)\s*<\/title>[^]*?<body\b[^>]*>([^]*?)<\/body>/gi)) {
    const type = /^notice/i.test(bloc[1]) ? 'notice' : 'rcp';
    if (paire[type]) throw new Error('Document en double : ' + type);
    // La BDPM insère parfois un span dans un attribut de son lien de
    // retour. Ne retirer que ce balisage, jamais le titre visible.
    const corps = bloc[2]
      .replace(/((?:name|id|aria-describedby)="(?:tooltip-(?:rpc|rcp|notice|annexe)-page-top-)?Ann3b)<span id='[^']+'>([^<"]+)<\/span>"/gi, '$1$2"')
      .replace(/<span\b[^>]*\bid=["']tooltip-(?:rpc|rcp|notice|annexe)-page-top-[^>]*>\s*Redirection vers le haut de page\s*<\/span>/gi, '')
      .replace(/<a\b[^>]*\blien-retour-hautdepage\b[^>]*>\s*<\/a>/gi, '');
    const marque = corps.match(/<p\b[^>]*\bDateNotif\b[^>]*>([^]*?)<\/p>/i);
    const date = detaguer(marque?.[1]).match(/ANSM\s*-\s*Mis à jour le\s*:\s*(\d{2})\/(\d{2})\/(\d{4})/i);
    const revision = date ? [date[3], date[2], date[1]].join('-') : null;
    if (revision && new Date(revision).toISOString().slice(0, 10) !== revision) throw new Error('Date ANSM invalide');
    const html = corps.replace(marque?.[0] ?? '', '').trim();
    if (/Redirection vers le haut de page/i.test(html)) throw new Error('Habillage BDPM résiduel');
    // Xenetix et Havrix répartissent le nom et la forme sur deux
    // paragraphes. Toujours confronter le nom entier au catalogue.
    const repere = type === 'notice' ? /\bAnn3bDenomination\b/i : /\bRcpDenomination\b/i;
    const index = html.search(repere);
    const paragraphes = index < 0 ? null : html.slice(index).match(
      /^[^]*?<\/p>\s*<p\b[^>]*>([^]*?)<\/p>(?:\s*<p\b[^>]*>([^]*?)<\/p>)?/i);
    const [, denomination, suite] = paragraphes ?? [];
    // La BDPM emploie aussi un l minuscule pour le I de l'iode dans ces deux noms.
    const variantes = [nom];
    if (/^(TELEBRIX GASTRO|OPTIRAY 300) /.test(nom)) variantes.push(nom.replace('(300 mg l/mL)', '(300 mg I/mL)'));
    if (nom === 'VENOFER 20 mg/mL, solution injectable (IV)') variantes.push('VENOFER 20 mg de fer/mL, solution injectable (IV)');
    const attendus = variantes.map(identite);
    const noms = [denomination];
    if (suite) noms.push(denomination + ' ' + suite, denomination + '. ' + suite);
    if (!denomination || !noms.some(libelle => attendus.includes(identite(detaguer(sanitizeDocument(libelle)))))) {
      throw new Error('Dénomination à vérifier · ' + type);
    }
    paire[type] = { html, revision, hash: empreinte(html), version: PARSER_VERSION };
  }
  if (!paire.rcp || !paire.notice) throw new Error('RCP ou notice HTML absent');
  return paire;
}

export function validerSections(type, resultat, pdf = false, hash) {
  if (resultat?.statut !== 'ok') throw new Error(type + ' incomplet · ' + (resultat?.manquantes ?? []).join(', '));
  const { sections } = resultat;
  if (type === 'rcp') {
    const { erreurs, atypiques } = verifierRcpPdf(sections, hash);
    if (erreurs.length || (pdf && atypiques.length)) throw new Error('RCP à comparer · ' + [...erreurs, ...atypiques].join(', '));
  }
  const obligatoires = type === 'notice' ? ['1','2','3','4','5','6'] : ['1','2','3','4.1','4.4','6.3'];
  for (const numero of obligatoires) {
    const lignes = sections.filter(item => item.numero === numero);
    if (lignes.length !== 1 || !avecContenu(sections, numero)) throw new Error(type + ' · rubrique à vérifier ' + numero);
  }
  return sections;
}

export function decouperHtml(paire) {
  for (const [type, doc] of Object.entries(paire)) {
    doc.sections = validerSections(type, splitDocument(sanitizeDocument(doc.html), type));
  }
  return paire;
}

// Variantes typographiques des dénominations officielles. La présentation
// Hyrimoz est contrôlée par blocHyrimoz avant cette comparaison.
function nomPdf(nom) {
  if (nom === STYLO + ' (0,4 mL)' || nom === STYLO + ' (0,8 mL)') return STYLO;
  if (nom === 'VYJUVEK 5 x 1 000 000 000 unités formant plages /mL, de suspension et gel pour gel') {
    return 'Vyjuvek 5×10⁹ unités formant plage /mL suspension et gel pour gel';
  }
  return titreAmgevita(nom) ?? nom;
}

const identitePdf = texte => identite(texte.replaceAll('10⁹', '1000000000')
  .replace(/\.\s*Vaccin /gi, ' Vaccin ').replace(/rubéoleux \(vivant\)\./gi, 'rubéoleux (vivant)')
  .replace(/comprimés à libération prolongée/gi, 'comprimé à libération prolongée')
  .replace('plage /mL de suspension', 'plage /mL suspension'));

// Seules ces deux notices EMA ont été vérifiées avec un titre abrégé.
// Exiger la mention du dispositif pour le dosage concerné en rubrique 6.
function noticeConforme(titre, nom, sections) {
  if (titre.includes(nom)) return true;
  const contenu = sections.find(item => item.numero === '6')?.texte ?? '';
  if (nom === identitePdf('INHIXA 10 000 UI (100 mg)/1 mL, solution injectable en seringue préremplie')) {
    return titre.includes(identitePdf('Inhixa 10 000 UI (100 mg)/1 ml solution injectable'))
      && /Inhixa 10 000 UI \(100 mg\)\/1 ml est 1 ml de solution dans:\s*une seringue graduée/i.test(contenu);
  }
  if (nom === identitePdf('ARIXTRA 2,5 mg/0,5 ml, solution injectable en seringue pré-remplie')) {
    return titre.includes(identitePdf('Arixtra 2,5 mg/0,5 ml solution injectable'))
      && /Chaque seringue pré-remplie de 0,5 ml contient 2,5 mg/i.test(contenu);
  }
  return false;
}

export function decouperPdf(texte, denomination, hash) {
  const paire = {};
  const nom = identitePdf(nomPdf(denomination));
  for (const doc of pdfEnDocuments(texte, { denomination })) {
    if (!['rcp', 'notice'].includes(doc.type)) continue;
    const sections = validerSections(doc.type, splitDocument(doc.html, doc.type, { completer: false }), true, hash);
    if (doc.type === 'notice' && !noticeConforme(identitePdf(detaguer(doc.html.slice(0, 1000))), nom, sections)) {
      throw new Error('Dénomination PDF à vérifier · notice');
    }
    paire[doc.type] = { sections, hash, version: VERSION_PDF, revision: null };
  }
  if (!paire.rcp || !paire.notice) throw new Error('Paire PDF incomplète');
  const titre = paire.rcp.sections.find(item => item.numero === '1').texte;
  if (!identitePdf(titre).includes(nom)) throw new Error('Dénomination PDF à vérifier · RCP');
  return paire;
}
