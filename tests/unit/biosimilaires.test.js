import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { statutBiologique, groupeBiologique, substitutionBiosimilaires } from '../../src/biosimilaires.js';
import { regrouperSpecialites } from '../../src/specialites.js';

describe('biosimilaires', () => {
  it('reconnaît la référence et ses biosimilaires au début du nom', () => {
    assert.equal(statutBiologique('LOVENOX 4 000 UI (40 mg)/0,4 ml, solution injectable'), 'reference');
    assert.equal(statutBiologique('ENOXAPARINE ARROW 2 000 UI (20 mg)/0,2 mL, solution injectable'), 'biosimilaire');
    assert.equal(statutBiologique('INHIXA 2 000 UI, solution injectable'), 'biosimilaire');
    assert.equal(statutBiologique('DOLIPRANE 1000 mg, comprimé'), null);
  });

  it('ne reconnaît pas un nom qui en prolonge un autre', () => {
    assert.equal(statutBiologique('LANTUSX 100 unités/ml, solution'), null);
  });

  // Pas l'ordre alphabétique : LOVENOX avant INHIXA.
  it('met la référence en tête de sa forme', () => {
    const [forme] = regrouperSpecialites([
      { id: '1', denomination: 'INHIXA 2 000 UI (20 mg)/0,2 mL, solution injectable', forme_pharmaceutique: 'solution injectable', titulaires: 'T' },
      { id: '2', denomination: 'LOVENOX 2 000 UI (20 mg)/0,2 ml, solution injectable', forme_pharmaceutique: 'solution injectable', titulaires: 'S' },
    ]);
    assert.deepEqual(forme.noms.map((nom) => [nom.nom, nom.biologique]), [['LOVENOX', 'reference'], ['INHIXA', 'biosimilaire']]);
  });

  // Le rituximab n'est pas substituable en officine.
  it('vérifie la présence dans l’annexe de substitution', () => {
    assert.deepEqual(groupeBiologique('INHIXA 4 000 UI, solution injectable'),
      { substance: 'énoxaparine', reference: 'LOVENOX', inscritArrete: true, role: 'biosimilaire' });
    assert.equal(groupeBiologique('TRUXIMA 500 mg, solution').inscritArrete, false);
    assert.equal(groupeBiologique('DOLIPRANE 1000 mg'), null);
  });
});

describe('substitutionBiosimilaires', () => {
  it('rend les liens de l’arrêté et d’ameli en https', () => {
    const substitution = substitutionBiosimilaires();
    assert.match(substitution.url_arrete, /^https:\/\/www\.legifrance\.gouv\.fr\//);
    assert.match(substitution.url_conditions, /^https:\/\/www\.ameli\.fr\//);
  });
});

describe('Concordance ANSM et arrêté du 22 octobre 2026', () => {
  it('conserve les deux groupes de dénosumab et les rattachements de l’annexe', () => {
    assert.equal(groupeBiologique('JUBBONTI 60 mg').reference, 'PROLIA');
    assert.equal(groupeBiologique('JUBBONTI 60 mg').inscritArrete, true);
    assert.equal(groupeBiologique('XBONZY 120 mg').reference, 'XGEVA');
    assert.equal(groupeBiologique('XBONZY 120 mg').inscritArrete, true);
    assert.equal(groupeBiologique('OMLYCLO 150 mg').inscritArrete, true);
    assert.equal(groupeBiologique('VISLYFA').inscritArrete, true);
  });

  it('ne propage pas une inscription à toutes les marques de la même DCI', () => {
    for (const nom of ['DÉNOSUMAB ASCEND 120 mg', 'HEFIYA', 'MYNZEPLI', 'QOYVOLMA']) {
      assert.equal(statutBiologique(nom), 'biosimilaire');
      assert.equal(groupeBiologique(nom).inscritArrete, false);
    }
    const annexe = substitutionBiosimilaires().groupes;
    assert.equal(annexe.length, 14);
    assert.ok(annexe.find(ligne => ligne.reference === 'EYLEA').biosimilaires.includes('MYNZELPI'));
  });

  it('respecte les présentations sans biosimilaire associé signalées par l’ANSM', () => {
    for (const nom of ['EYLEA 114,3 mg/mL', 'TYSABRI 150 mg', 'MABTHERA 1 400 mg', 'MABTHERA 1600mg', 'HERCEPTIN 600 mg']) {
      assert.equal(statutBiologique(nom), null, nom);
    }
    assert.equal(statutBiologique('EYLEA 40 mg/mL'), 'reference');
    assert.equal(statutBiologique('TYSABRI 300 mg'), 'reference');
  });
});
