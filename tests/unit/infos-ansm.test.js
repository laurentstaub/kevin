import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lireInfosAnsm, verifierImport } from '../../src/infos-ansm.js';
import { absencesRecentes } from '../../src/document-bdpm.js';

describe('Import des informations importantes', () => {
  const html = '<a href="https://ansm.sante.fr/actualites/test">Information de sécurité</a>';
  const ligne = `61111111\t2026-03-01\t2027-03-01\t${html}`;

  it('conserve la source UTF-8 et accepte une fin ouverte', () => {
    const fichier = Buffer.from(`\uFEFF${ligne}\r\n${ligne.replace('2027-03-01', '')}\r\n`);
    const [fermee, ouverte] = lireInfosAnsm(fichier);
    assert.deepEqual(fermee, { cis: '61111111', debut: '2026-03-01', fin: '2027-03-01', html });
    assert.equal(ouverte.fin, null);
  });

  it('rejette tout le lot si une ligne est invalide', () => {
    for (const texte of [ligne, '', 'erreur HTTP', ligne.replace('61111111', 'x'),
      ligne.replace('2027-03-01', '2026-02-30'), ligne.replace('2027', '2025'),
      ligne.replace('ansm.sante.fr', 'exemple.org')]) {
      assert.throws(() => lireInfosAnsm(Buffer.from(texte ? `${ligne}\n${texte}` : '')));
    }
    assert.throws(() => lireInfosAnsm(Buffer.from([0xff])));
  });

  it('compare les volumes sur le même catalogue et interdit un retour en arrière', () => {
    const bilan = { rattachees: 7000, apres: 8000, ancienne: '2024-10-24', recente: '2026-11-27', ignores: 2200 };
    assert.doesNotThrow(() => verifierImport(bilan));
    for (const changement of [{ apres: 0 }, { apres: 5100 }, { ignores: 6000 }, { recente: '2023-01-01' }]) {
      assert.throws(() => verifierImport({ ...bilan, ...changement }));
    }
  });
});

describe('Collecte des documents', () => {
  it('retente les absences anciennes, sans date ou datées dans le futur', () => {
    const jour = 86400000;
    const date = Date.now();
    const cache = { ancien: 'absent', mois: date - 30 * jour, futur: date + jour, hier: date - jour };
    assert.deepEqual(absencesRecentes(cache, date), { hier: date - jour });
  });
});
