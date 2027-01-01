import { it } from 'node:test';
import assert from 'node:assert/strict';
import { repliEma, blocAmgevita } from '../../src/amgevita.js';

const titre = 'AMGEVITA 40 mg, solution injectable en stylo prérempli';
const nom = titre + ' (0,4 mL)';

it('réserve le lien EMA de secours au CIS, au titre et au lien vide vérifiés', () => {
  const page = `aria-label="Titre du medicamant ${nom}" href="" target="_blank">Vers le RCP et la notice`;
  assert.match(repliEma('67755508', page), /amgevita-epar-product-information_fr.pdf$/);
  assert.equal(repliEma('67088865', page), null);
  assert.equal(repliEma('67755508', page.replace('href=""', 'href="nouveau"')), null);
});

it('distingue les deux volumes du même stylo dans le RCP et la notice', () => {
  for (const type of ['rcp', 'notice']) {
    const bloc = volume => type === 'notice'
      ? `${titre}\nCe que contient AMGEVITA\n40 mg d’adalimumab dans ${volume} mL. Les autres composants`
      : `${titre}\n2. COMPOSITION QUALITATIVE\n${titre}\n40 mg d’adalimumab dans ${volume} mL`;
    const bon = bloc('0,4');
    const autre = bloc('0,8');
    assert.equal(blocAmgevita([autre, bon], nom, type), bon);
    for (const blocs of [[autre], [bon, bon], [bon.replace('40 mg d', '80 mg d')]]) {
      assert.throws(() => blocAmgevita(blocs, nom, type), /non confirmée/);
    }
  }
});
