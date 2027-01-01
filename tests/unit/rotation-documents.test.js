import { it } from 'node:test';
import assert from 'node:assert/strict';
import { rotation, cachePdf, redirectionPdf } from '../../src/rotation-documents.js';

const jour = 86400000;
const date = 200 * jour;
const fiche = (cis, valeurs = {}) => ({ cis, parsed_at: new Date(jour), source: 'bdpm_html',
  rcp: 'rcp', notice: 'notice', ...valeurs });
const liste = (...rows) => new Map(rows.map(row => [row.cis, row]));
const recents = { verifie_le: new Date(date - jour), empreintes: { rcp: 'rcp', notice: 'notice' } };

it('respecte les deux bases, les empreintes, les échéances et les retours manuels', () => {
  const base = liste(fiche('a', recents), fiche('b', recents), fiche('c', recents),
    fiche('d', { erreur: 'Retour manuel' }), fiche('e', { erreur: 'échec', tentative: new Date(date - jour) }),
    fiche('f', { ...recents, verifie_le: new Date(date - 84 * jour) }));
  const copie = new Map(base);
  copie.set('b', fiche('b', { ...recents, notice: 'changement' }));
  copie.set('c', fiche('c'));
  copie.set('d', fiche('d'));
  const { lot, total } = rotation([base, copie], null, 200, date);
  assert.equal(total, 3);
  assert.deepEqual(lot.map(item => item.cis), ['f', 'b', 'c']);
  assert.deepEqual(rotation([base], ['d', 'a'], 1, date).lot.map(item => item.cis), ['d']);
});

it('mélange les sources et rapproche les PDF communs sans dépasser le lot', () => {
  const pdf = (cis, rcp) => fiche(cis, { source: 'bdpm_pdf', rcp });
  const base = liste(fiche('a'), fiche('b'), fiche('c'), pdf('d','x'), pdf('e','y'), pdf('f','x'));
  const { lot } = rotation([base], null, 4, date);
  assert.deepEqual(lot.map(item => item.cis), ['d','f','a','b']);
  assert.equal(rotation([base], null, 200, date).lot.length, 6);
  assert.equal(rotation([liste()], null, 200, date).lot.length, 0);
});

it('réutilise le texte uniquement pour la même URL, avec éviction et sans mémoriser les erreurs', async () => {
  let appels = 0;
  const cache = cachePdf(async lien => {
    appels++;
    if (appels === 1) throw new Error('HTTP 503');
    return lien;
  }, texte => ({ texte }), 2);
  await assert.rejects(cache.lire('a'), /503/);
  assert.equal((await cache.lire('a')).texte, 'a');
  await cache.lire('a');
  await cache.lire('b');
  await cache.lire('a');
  assert.equal(appels, 4);
  assert.deepEqual(cache.stats, { telecharges: 3, reutilises: 1 });
});

it('réserve une reprise aux échecs arrivés à échéance sans bloquer la première passe', () => {
  const nouveau = fiche('nouveau');
  const erreur = fiche('reprise', { erreur: 'erreur de lecture', tentative: new Date(date - 6 * jour) });
  const base = liste(nouveau, erreur, fiche('attente', { erreur: 'échec', tentative: new Date(date - 5 * jour) }));
  assert.deepEqual(rotation([base], null, 2, date).lot.map(item => item.cis), ['reprise', 'nouveau']);
});

it('ne suit que le changement de nom du PDF sur le même site français de l’EMA', () => {
  const site = 'https://www.ema.europa.eu';
  const ancien = site + '/fr/documents/product-information/tenkasi-previously-orbactiv-epar-product-information_fr.pdf';
  const chemin = '/fr/documents/product-information/tenkasi-epar-product-information_fr.pdf';
  assert.equal(redirectionPdf(ancien, chemin), site + chemin);
  for (const lien of [null, '//example.org' + chemin, chemin.replace('_fr', '_en'), '/fr/autre.pdf']) {
    assert.throws(() => redirectionPdf(ancien, lien), /Redirection/);
  }
});
