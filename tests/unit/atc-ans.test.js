import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lireAtc } from '../../src/atc-ans.js';

function entree(code, display, parent, type = '5', status = 'active') {
  return { code, display, property: [
    { code: 'type', valueString: type },
    { code: 'status', valueString: status },
    { code: 'parent', valueCode: parent },
  ] };
}

function referentiel() {
  const concept = [
    entree('N', 'système nerveux', 'ATC', '1'),
    entree('N01BB01', 'bupivacaïne', 'N01BB'),
    entree('N01BB02', 'retiré', 'N01BB', '5', 'inactive'),
    entree('N01BB03', 'parent erroné', 'N01AB'),
    entree('N01BB04', 'mauvais niveau', 'N01BB', '4'),
    entree('N01BB05', 'a'.repeat(201), 'N01BB'),
    ...Array.from({ length: 7000 }, (_, index) => {
      const prefixe = 'A' + String(Math.floor(index / 100)).padStart(2, '0') + 'AA';
      return entree(prefixe + String(index % 100).padStart(2, '0'), 'Libellé', prefixe);
    }),
  ];
  return {
    resourceType: 'CodeSystem', url: 'https://smt.esante.gouv.fr/terminologie-atc',
    version: '2026-02', meta: { versionId: '5' }, status: 'active', content: 'complete',
    concept, count: concept.length,
  };
}

describe('Terminologie ATC ANS', () => {
  it('garde le français intact et écarte les entrées retirées, incohérentes ou trop longues', () => {
    const { classes } = lireAtc(referentiel());
    assert.equal(classes.size, 7002);
    assert.deepEqual(classes.get('N01BB01'), { libelle: 'bupivacaïne', parent: 'N01BB', niveau: 5 });
    assert.equal(classes.get('N').parent, null);
  });

  it('refuse une réponse partielle, ambiguë ou de langue inattendue', () => {
    const source = referentiel();
    assert.throws(() => lireAtc({ ...source, count: 8000 }), /incomplète/);
    source.concept[0].display = 'nervous system';
    assert.throws(() => lireAtc(source), /langue/);
    source.concept[1] = source.concept[0];
    assert.throws(() => lireAtc(source), /double/);
  });
});
