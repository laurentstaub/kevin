import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cratProduit, cratRecherche } from '../../src/crat.js';
import { indexerCrat } from '../../src/index-crat.js';

const ulipristal = { composition: [['52476', '30 mg']], voies_administration: 'orale' };
const index = JSON.parse(readFileSync(new URL('../../data/crat/liens.json', import.meta.url), 'utf8'));

describe('Renvois au CRAT', () => {
  it('réserve le pilote aux spécialités orales d’ulipristal à 30 mg', () => {
    const [page] = cratProduit(ulipristal);
    assert.deepEqual(page.liens.map(lien => lien.url), ['https://www.lecrat.fr/6271/', 'https://www.lecrat.fr/6272/']);
    assert.deepEqual(cratProduit({ ...ulipristal, composition: [['52476', '5 mg']] }), []);
    assert.deepEqual(cratProduit({ ...ulipristal, voies_administration: 'cutanée' }), []);
  });

  it('ne stocke que les noms, les codes et les liens publics uniques', () => {
    const codes = new Set();
    for (const page of index) {
      assert.ok(page.nom && page.codes.length && (page.grossesse || page.allaitement));
      assert.ok(Object.keys(page).every(cle => ['nom', 'codes', 'grossesse', 'allaitement'].includes(cle)));
      for (const code of page.codes) {
        assert.match(code, /^\d+$/);
        assert.ok(!codes.has(code), code);
        codes.add(code);
      }
      for (const lien of [page.grossesse, page.allaitement].filter(Boolean)) {
        assert.match(lien, /^https:\/\/www\.lecrat\.fr\/\d+\/$/);
      }
    }
  });

  it('refuse homonymes, classe, marque, voie restreinte et URL externe au domaine', () => {
    const page = (titre, id) => ({ title: titre, url: 'https://www.lecrat.fr/' + id + '/' });
    const pages = indexerCrat([
      page('Ulipristal acétate- Grossesse', 6271), page('Ulipristal acétate &#8211; Allaitement', 6272),
      page('Lévonorgestrel – Grossesse', 1), page('Lévonorgestrel – Grossesse', 2),
      page('Trétinoïne locale – Grossesse', 3), page('AINS – Allaitement', 4), page('Marque® – Grossesse', 5),
      { title: 'Ibuprofène – Allaitement', url: 'https://www.lecrat.fr.example/1/' },
    ], ["ACÉTATE D'ULIPRISTAL", 'LEVONORGESTREL', 'TRÉTINOÏNE', 'IBUPROFÈNE', 'MARQUE'].map((nom, i) =>
      ({ code_substance: String(i), denomination_substance: nom })));
    assert.deepEqual(pages, [{ nom: 'Ulipristal acétate', codes: ['0'], grossesse: 'https://www.lecrat.fr/6271/', allaitement: 'https://www.lecrat.fr/6272/' }]);
  });

  it('sépare les substances, regroupe sel et FT et omet les thèmes absents', () => {
    const pages = cratProduit({ composition: [['02202'], ['02092'], ['02202'], ['00000'], ['01758']] });
    assert.deepEqual(pages.map(page => page.nom), ['Paracétamol', 'Ibuprofène', 'Dropéridol']);
    assert.deepEqual(pages.at(-1).liens.map(lien => lien.libelle), ['Grossesse']);
    assert.deepEqual(cratProduit({}), []);
    assert.deepEqual(cratProduit({ composition: [['05431'], ['05432']] }).map(page => page.nom), ['Lidocaïne']);
  });

  it('ne retient que le thème demandé et les liens communs à toutes les spécialités', async () => {
    const pool = { query: async () => ({ rows: [{ composition: [['02202'], ['02092']] }, { composition: [['02202']] }] }) };
    for (const [terme, libelle] of [['Lait maternel', 'Allaitement'], ['allaiter', 'Allaitement'], ['enceinte', 'Grossesse'],
      ['2e trimestre', 'Grossesse'], ['Tératogène', 'Grossesse'], ['malformations', 'Grossesse']]) {
      const resultat = await cratRecherche(pool, terme, ['1', '2']);
      assert.deepEqual(resultat.map(ligne => ligne.nom), ['Paracétamol']);
      assert.deepEqual(resultat[0].liens.map(lien => lien.libelle), [libelle]);
    }
    assert.deepEqual(await cratRecherche(null, 'lait', ['1']), []);
    assert.deepEqual(await cratRecherche(null, 'grossesse', []), []);
  });
});
