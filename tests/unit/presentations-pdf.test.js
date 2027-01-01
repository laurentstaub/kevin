import { it } from 'node:test';
import assert from 'node:assert/strict';
import { blocHyrimoz, exposantsVyjuvek } from '../../src/presentations-pdf.js';
import { versHtml, choisirBloc } from '../../src/pdf.js';
import { splitDocument } from '../../src/split.js';

it('Hyrimoz associe la composition et la notice du bon stylo, ou échoue', () => {
  const titre = 'Hyrimoz 40 mg, solution injectable en stylo prérempli';
  const nom = 'HYRIMOZ 40 mg, solution injectable en stylo prérempli (0,4 mL)';
  for (const type of ['rcp', 'notice']) {
    const bloc = volume => type === 'notice'
      ? `${titre}\nadalimumab 40 mg/${volume} mL`
      : `${titre}\n2. COMPOSITION QUALITATIVE ET QUANTITATIVE\n${titre}\nUn stylo prérempli unidose de ${volume} mL contient 40 mg d’adalimumab.`;
    const bon = bloc('0,4');
    const autre = bloc('0,8');
    assert.equal(blocHyrimoz([autre, bon], nom, type), bon);
    for (const blocs of [[autre], [bon, bon], [bon.replaceAll('stylo prérempli', 'seringue préremplie')]]) {
      assert.throws(() => blocHyrimoz(blocs, nom, type), /non confirmée/);
    }
  }
});

it('Vyjuvek conserve les puissances du tableau, y compris les exposants décalés', () => {
  const brut = 'Vyjuvek 5×109 unités\n 40 à 60    8×10 à < 1,2×10\n       8    9\n     0,4 à < 0,6';
  assert.match(exposantsVyjuvek(brut), /5×10⁹ unités\s+40 à 60\s+8×10⁸ à < 1,2×10⁹\s+0,4 à < 0,6/);
  assert.throws(() => exposantsVyjuvek(brut.replace('8    9', '8')), /Exposant/);
  assert.equal(exposantsVyjuvek('Autre document 5×109'), 'Autre document 5×109');
});

it('la notice privilégie le corps sans points, même quand le sommaire tient sur plusieurs lignes', () => {
  const titres = ['Qu’est-ce-que Produit ?', 'Quelles sont les informations à connaître',
    'Sous quelle forme Produit est-il administré ?', 'Quels sont les effets indésirables ?',
    'Comment conserver Produit ?', 'AUTRES INFORMATIONS'];
  const sommaire = titres.map((titre, index) => (index + 1) + '. ' + titre).join('\n')
    .replace('à connaître', 'à connaître\navant utilisation ?');
  const corps = titres.map((titre, index) => (index + 1) + '     ' + titre + '\n\nTexte ' + index).join('\n\n');
  const html = versHtml(sommaire + '\n\n' + corps + '\n1 Choix du site', 'notice');
  const notice = splitDocument(html, 'notice', { completer: false });
  assert.equal(notice.statut, 'ok');
  assert.equal(notice.sections.length, 6);
  notice.sections.forEach((section, index) => assert.ok(section.texte.startsWith('Texte ' + index)));
});

it('le numéro isolé de Zebinix garde le texte de la rubrique entre 4 et 4.2', () => {
  const brut = '4. DONNEES CLINIQUES\n4.1\n\nZebinix est indiqué:\n\nTexte\n4.2 Posologie et mode d’administration';
  const html = versHtml(brut, 'rcp');
  assert.match(html, /<h2>4\.1 Indications thérapeutiques<\/h2>/);
  assert.match(html, /<p>Zebinix est indiqué:<\/p>/);
  assert.doesNotMatch(versHtml(brut.replace('Zebinix', 'Exemple'), 'rcp'), /<h2>4\.1/);
});

it('recolle les deux parties du numéro 4.2 dans le titre HTML d’Illuccix', () => {
  const html = '<p>4.1. Indications thérapeutiques</p><p>Texte</p>'
    + '<p><a>4.<span>2. </span>Posologie et mode d’administration</a></p><p>Texte original</p>'
    + '<p>4.3. Contre-indications</p><p>Texte</p>';
  const { sections } = splitDocument(html, 'rcp');
  assert.equal(sections.find(section => section.numero === '4.2')?.texte, 'Texte original');
});

it('Simponi distingue le dosage du titre de la concentration mentionnée en composition', () => {
  const bloc = (dose, forme) => [
    '1. DENOMINATION DU MEDICAMENT',
    'Simponi ' + dose + ', solution injectable en ' + forme,
    '2. COMPOSITION QUALITATIVE ET QUANTITATIVE', '100 mg par mL',
  ].join('\n');
  const stylo = 'stylo prérempli';
  const bon = bloc('100 mg', stylo);
  const autres = [bloc('45 mg/0,45 mL', stylo), bloc('100 mg', 'seringue préremplie')];
  const nom = 'SIMPONI 100 mg, solution injectable en stylo prérempli';
  assert.equal(choisirBloc([...autres, bon], nom), bon);
  assert.equal(choisirBloc([bon, ...autres], nom), bon);
});

it('privilégie le RCP de la présentation seule devant une unidose ou un conditionnement combiné', () => {
  const bloc = titre => '1. DÉ NOMINATION DU MÉ DICAMENT\n' + titre + '\n2. COMPOSITION QUALITATIVE ET QUANTITATIVE';
  const seul = bloc('CHAMPIX 1 mg comprimés pelliculés');
  const combine = bloc('CHAMPIX 0,5 mg comprimés pelliculés\nCHAMPIX 1 mg comprimés pelliculés');
  assert.equal(choisirBloc([combine, seul], 'CHAMPIX 1 mg, comprimé pelliculé'), seul);
  const flacon = bloc('LUMIGAN 0,3 mg/ml, collyre en solution');
  assert.equal(choisirBloc([bloc('LUMIGAN 0,3 mg/ml, collyre en solution en récipient unidose'), flacon],
    'LUMIGAN 0,3 mg/ml, collyre en solution'), flacon);
  const grand = bloc('Tenkasi 1 200 mg, poudre');
  assert.equal(choisirBloc([bloc('Tenkasi 400 mg, poudre'), grand], 'TENKASI 1200 mg, poudre'), grand);
});
