import { longueurRcpInclus } from '../../src/publication-documents.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { extrairePaire, decouperHtml } from '../../src/renouvellement.js';

const nom = 'EXEMPLE 10 mg, comprimé';
const bloc = (titre, classe, date, produit) => `<TITLE>${titre}</TITLE><BODY>
  <p class="DateNotif">ANSM - Mis à jour le : ${date}</p>
  <p class="${classe}">Dénomination</p><p>${produit}</p></BODY>`;
const rcp = bloc('Résumé des Caractéristiques du Produit', 'RcpDenomination', '10/02/2025', nom);
const notice = bloc('Notice patient', 'Ann3bDenomination', '11/03/2026', nom);

it('sépare les révisions ANSM du RCP et de la notice de la date globale', () => {
  const paire = extrairePaire('01/01/2020' + notice + rcp, nom);
  assert.equal(paire.rcp.revision, '2025-02-10');
  assert.equal(paire.notice.revision, '2026-03-11');
  assert.doesNotMatch(paire.notice.html, /DateNotif/);
  assert.throws(() => decouperHtml(paire), /incomplet|vérifier/);
});

it('refuse un mauvais dosage, une notice absente et un RCP ambigu', () => {
  assert.throws(() => extrairePaire(rcp + notice.replace('10 mg', '110 mg'), nom), /Dénomination/);
  assert.throws(() => extrairePaire(rcp, nom), /absent/);
  assert.throws(() => extrairePaire(rcp + notice + rcp, nom), /double/);
});

it('vérifie la forme même si le nom de la notice occupe deux paragraphes', () => {
  const scindee = notice.replace(nom, 'EXEMPLE 10 mg,</p><p>comprimé');
  assert.ok(extrairePaire(rcp + scindee, nom).notice);
  assert.throws(() => extrairePaire(rcp + scindee.replace('comprimé', 'gélule'), nom), /Dénomination/);
});

it('retire les liens de retour dont un attribut contient le balisage du titre BDPM', () => {
  const ancre = "Ann3b<span id='Sportifs'>Sportifs</span>";
  const retour = `<a name="${ancre}">Sportifs</a><a href="#top" class="lien-retour-hautdepage"
    aria-describedby="tooltip-notice-page-top-${ancre}"></a>
    <span id="tooltip-notice-page-top-${ancre}">Redirection vers le haut de page</span>`;
  const page = notice.replace('</BODY>', retour + '</BODY>');
  const html = extrairePaire(rcp + page, nom).notice.html;
  assert.match(html, /<a name="Ann3bSportifs">Sportifs<\/a>/);
  assert.doesNotMatch(html, /Redirection|tooltip/);
  assert.throws(() => extrairePaire(rcp + notice.replace('</BODY>', 'Redirection vers le haut de page</BODY>'), nom), /résiduel/);
});

it('ne confond pas LP et une autre formulation, accepte la ponctuation du titre', () => {
  const page = (rcp + notice.replace(nom, 'EXEMPLE L.P. 10 mg, comprimé.')).replace(nom, 'EXEMPLE LP 10 mg, comprimé');
  const attendu = 'EXEMPLE LP 10 mg, comprimé';
  assert.ok(extrairePaire(page, attendu).notice);
  assert.throws(() => extrairePaire(page.replace('L.P.', 'LI'), attendu), /Dénomination/);
});

it('isole uniquement le RCP complet du même titre imbriqué dans la rubrique 10', () => {
  const titre = 'Exemple 10 mg';
  const bloc = '1. DÉ NOMINATION DU MÉ DICAMENT ' + titre + ' 2. COMPOSITION QUALITATIVE ET QUANTITATIVE 4.2 Texte 6.1 Texte 10. Date';
  assert.equal(longueurRcpInclus('Ancien dossier ' + bloc + bloc, titre), bloc.length);
  assert.equal(longueurRcpInclus(bloc, 'Exemple 20 mg'), null);
  assert.equal(longueurRcpInclus(bloc.replace('6.1', ''), titre), null);
});

it('préserve le sens du seuil de la dénomination entre HTML et catalogue', () => {
  const page = (rcp + notice).replaceAll('10 mg', '&#8805; 10 mg');
  const seuil = nom.replace('10 mg', 'supérieur ou égal à 10 mg');
  assert.ok(extrairePaire(page, seuil).rcp);
  assert.throws(() => extrairePaire(page.replace('8805', '8804'), seuil), /Dénomination/);
  assert.throws(() => extrairePaire(page, nom), /Dénomination/);
});

it('contrôle le complément de dénomination sur deux paragraphes dans les deux documents', () => {
  const page = (rcp + notice).replaceAll(nom, 'EXEMPLE 10 mg</p><p>Vaccin A');
  const attendu = 'EXEMPLE 10 mg. Vaccin A';
  assert.ok(extrairePaire(page, attendu).notice);
  assert.throws(() => extrairePaire(page.replace('Vaccin A', 'Vaccin B'), attendu), /Dénomination/);
});
