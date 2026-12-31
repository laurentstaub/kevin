import { it } from 'node:test';
import assert from 'node:assert/strict';
import { chargerBase } from '../integration/base.js';

it('refuse de charger les fixtures hors d’une base de test avant toute écriture', async () => {
  for (const nom of ['incidents_json', 'postgres', 'contest', 'testament']) {
    const requetes = [];
    const pool = {
      async query(sql) {
        requetes.push(sql);
        return { rows: [{ nom }] };
      },
    };
    await assert.rejects(chargerBase(pool), /base de test dédiée/);
    assert.equal(requetes.length, 1);
    assert.match(requetes[0], /^SELECT current_database\(\)/);
  }
});
