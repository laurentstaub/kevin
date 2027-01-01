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
