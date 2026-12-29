import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeRcp, correspondance } from '../../src/atc-rcp.js';

test('ATC complet explicitement attribué en tête de rubrique', () => {
  assert.equal(codeRcp('Classe pharmacothérapeutique : texte, code ATC : G04B D11 .'), 'G04BD11');
  assert.equal(codeRcp('Code ATC: N02BE01. Mécanisme'), 'N02BE01');
});

test('pas de déduction sur classe partielle, comparateur, code ambigu ou non attribué', () => {
  for (const texte of ['Code ATC : non encore attribué', 'Code ATC : J06BB',
    'Code ATC : N02BE010', 'Comparé au code ATC : N02BE01',
    'Classe : ancien code ATC : N02BE01', 'Code ATC : N02BE01 ou N02BE02',
    'Code ATC : N02BE01. Code ATC : autre', 'Code ATC : Z02BE01']) {
    assert.equal(codeRcp(texte), null, texte);
  }
});

test('un code par CIS, source explicite et abstention si les sources divergent', () => {
  const texte = 'Code ATC : N02BE01';
  assert.deepEqual(correspondance([], texte), { code: 'N02BE01', source: 'rcp_5.1' });
  assert.deepEqual(correspondance(['N02BE01', 'N02BE01'], texte), { code: 'N02BE01', source: 'medicam' });
  assert.equal(correspondance(['N02BE01', 'N02BE02'], texte), null);
  assert.equal(correspondance(['N02BE02'], texte), null);
  assert.equal(correspondance(['N02BE'], ''), null);
});
