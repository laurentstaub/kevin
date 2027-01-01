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
const identite = nom => deaccent(nom.toLowerCase()).replace(/[^a-z0-9.,%/]+/g, '').replace(/,(?!\d)/g, '')
  .replace(/comprimespellicules/g, 'comprimepellicule');

// Sur la fiche BDPM, chaque document est un HTML autonome dans la page.
// Les sommaires externes, modales et renvois DSFR ne font pas partie du texte.
export function extrairePaire(page, nom) {
  const paire = {};
  for (const bloc of page.matchAll(/<title>\s*(Résumé des Caractéristiques du Produit|Notice patient)\s*<\/title>[^]*?<body\b[^>]*>([^]*?)<\/body>/gi)) {
    const type = /^notice/i.test(bloc[1]) ? 'notice' : 'rcp';
    if (paire[type]) throw new Error('Document en double : ' + type);
    const corps = bloc[2]
      .replace(/<span\b[^>]*\bid=["']tooltip-(?:rpc|rcp|notice|annexe)-page-top-[^>]*>\s*Redirection vers le haut de page\s*<\/span>/gi, '')
      .replace(/<a\b[^>]*\blien-retour-hautdepage\b[^>]*>\s*<\/a>/gi, '');
    const marque = corps.match(/<p\b[^>]*\bDateNotif\b[^>]*>([^]*?)<\/p>/i);
    const date = detaguer(marque?.[1]).match(/ANSM\s*-\s*Mis à jour le\s*:\s*(\d{2})\/(\d{2})\/(\d{4})/i);
    const revision = date ? [date[3], date[2], date[1]].join('-') : null;
    if (revision && new Date(revision).toISOString().slice(0, 10) !== revision) throw new Error('Date ANSM invalide');
    const html = corps.replace(marque?.[0] ?? '', '').trim();
    if (/Redirection vers le haut de page/i.test(html)) throw new Error('Habillage BDPM résiduel');
    const denomination = type === 'notice'
      ? html.match(/\bAnn3bDenomination\b[^]*?<\/p>\s*<p\b[^>]*>([^]*?)<\/p>/i)?.[1]
      : html.match(/\bRcpDenomination\b[^]*?<\/p>\s*<p\b[^>]*>([^]*?)<\/p>/i)?.[1];
    // Xenetix place la forme dans le paragraphe suivant. La vérifier aussi.
    const suite = type === 'notice' && html.match(/\bAnn3bDenomination\b[^]*?<\/p>\s*<p\b[^>]*>[^]*?<\/p>\s*<p\b[^>]*>([^]*?)<\/p>/i)?.[1];
    // La BDPM emploie aussi un l minuscule pour le I de l'iode dans ces deux noms.
    const variantes = [nom];
    if (/^(TELEBRIX GASTRO|OPTIRAY 300) /.test(nom)) variantes.push(nom.replace('(300 mg l/mL)', '(300 mg I/mL)'));
    const attendus = variantes.map(identite);
    const noms = [denomination, ...(suite ? [denomination + ' ' + suite] : [])];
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
  .replace('plage /mL de suspension', 'plage /mL suspension'));

export function decouperPdf(texte, denomination, hash) {
  const paire = {};
  const nom = identitePdf(nomPdf(denomination));
  for (const doc of pdfEnDocuments(texte, { denomination })) {
    if (!['rcp', 'notice'].includes(doc.type)) continue;
    const sections = validerSections(doc.type, splitDocument(doc.html, doc.type, { completer: false }), true, hash);
    if (doc.type === 'notice' && !identitePdf(detaguer(doc.html.slice(0, 1000))).includes(nom)) {
      throw new Error('Dénomination PDF à vérifier · notice');
    }
    paire[doc.type] = { sections, hash, version: VERSION_PDF, revision: null };
  }
  if (!paire.rcp || !paire.notice) throw new Error('Paire PDF incomplète');
  const titre = paire.rcp.sections.find(item => item.numero === '1').texte;
  if (!identitePdf(titre).includes(nom)) throw new Error('Dénomination PDF à vérifier · RCP');
  return paire;
}
