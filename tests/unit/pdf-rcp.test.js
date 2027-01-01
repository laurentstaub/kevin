import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pdfEnDocuments, versHtml } from '../../src/pdf.js';
import { splitDocument } from '../../src/split.js';
import { verifierRcpPdf } from '../../src/controle-pdf.js';

const decouper = html => splitDocument(html, 'rcp', { completer: false }).sections;

describe('RCP européens', () => {
  it('sépare les présentations sans point après le numéro et écarte l’étiquetage', () => {
    const bloc = forme => [
      '1     DÉNOMINATION DU MÉDICAMENT', 'Exemple ' + forme,
      '2     COMPOSITION QUALITATIVE ET QUANTITATIVE', 'Composition',
      '3     FORME PHARMACEUTIQUE', forme,
      '4     INFORMATIONS CLINIQUES', '4.1 Indications thérapeutiques', 'Texte',
      '4.2 Posologie et mode d’administration', 'Présentation ' + forme, '12 ans et plus',
    ].join('\n');
    const pdf = ['ANNEXE I', bloc('flacon'), bloc('seringue'), 'ANNEXE II', 'ANNEXE III',
      '1. DÉNOMINATION DU MÉDICAMENT', 'Carton', '4. FORME PHARMACEUTIQUE ET CONTENU'].join('\n');
    const [rcp] = pdfEnDocuments(pdf, { denomination: 'Exemple seringue' });
    const sections = decouper(rcp.html);
    assert.deepEqual(sections.map(section => section.numero), ['1', '2', '3', '4', '4.1', '4.2']);
    assert.equal(sections[0].texte, 'Exemple seringue');
    assert.doesNotMatch(rcp.html, /flacon|Carton/);
    assert.match(sections.at(-1).texte, /12 ans/);
  });

  it('reconnaît le titre 4.5 collé sans transformer les valeurs en titres', () => {
    const html = versHtml('4.5Interactions avec d’autres médicaments et autres formes d’interactions\n4.5mg', 'rcp');
    assert.match(html, /<h2>4\.5 Interactions/);
    assert.doesNotMatch(html, /<h2>4\.5mg/);
  });

  it('retrouve deux titres exacts non numérotés entre leurs voisins', () => {
    const texte = ['5.1 Propriétés pharmacodynamiques', 'A', 'Propriétés pharmacocinétiques', 'B',
      '5.3 Données de sécurité préclinique', 'C', '6. DONNÉES PHARMACEUTIQUES',
      'Liste des excipients', 'D', '6.2 Incompatibilités', 'E'].join('\n');
    const sections = decouper(versHtml(texte, 'rcp'));
    assert.equal(sections.find(section => section.numero === '5.2').texte, 'B');
    assert.equal(sections.find(section => section.numero === '6.1').texte, 'D');
    assert.doesNotMatch(versHtml('Liste des excipients\nD', 'rcp'), /<h2>/);
    assert.doesNotMatch(versHtml(texte.replace('D\n6.2', 'D\nListe des excipients\n6.2'), 'rcp'), /<h2>6\.1/);
  });

  it('distingue les lacunes, filigranes et titres atypiques à relire', () => {
    const section = (numero, libelle, texte = 'Texte') => ({ numero, libelle, texte });
    const bilan = verifierRcpPdf([
      section('4.2', 'ica'), section('4.3', 'Contre-indications', ' '),
      section('4.5', 'Interactions'), section('4.5', 'Interactions'),
      section('5.2', 'Propriétés pharmacodynamiques'),
    ]);
    assert.deepEqual(bilan.erreurs, ['4.2 titre tronqué', '4.3 vide', '4.5 en double',
      '4.6 absente', '4.8 absente', '5.1 absente', '6.1 absente']);
    assert.deepEqual(bilan.atypiques, ['5.2 « Propriétés pharmacodynamiques »']);
  });
});

it('Valdoxan conserve le paragraphe intercalé entre 5.2 et son titre', () => {
  const texte = ['5.1 Propriétés pharmacodynamiques', 'A',
    "5.2. Les données disponibles sur la sécurité d’emploi et l'efficacité dans le sous-groupe des",
    'patients (± 18,3).Propriétés pharmacocinétiques', 'Absorption',
    '5.3 Données de sécurité préclinique', 'C'].join('\n');
  const section = decouper(versHtml(texte, 'rcp')).find(item => item.numero === '5.2');
  assert.equal(section.libelle, 'Propriétés pharmacocinétiques');
  assert.match(section.texte, /^Les données disponibles .*patients \(± 18,3\)\.\s+Absorption$/s);
});

it('ne valide un titre atypique que pour le PDF et le libellé contrôlés', () => {
  const hash = '803c89997393709393f76008b044b7ee4b5d76ea';
  const sections = [{ numero: '5.2', libelle: 'Propriétés pharmacodynamiques', texte: 'Texte' }];
  assert.equal(verifierRcpPdf(sections, hash).confirmes.length, 1);
  assert.equal(verifierRcpPdf(sections, 'nouvelle édition').atypiques.length, 1);
  sections[0].libelle += ' suite';
  assert.equal(verifierRcpPdf(sections, hash).atypiques.length, 1);
});

it('un sous-titre vide ou le numéro 4.50 ne suffit pas à valider 4.5', () => {
  const sections = [{ numero: '4.5', libelle: 'Interactions', texte: '' },
    { numero: '4.50', texte: 'Texte' }, { numero: '4.5.1', texte: '—' }];
  assert.ok(verifierRcpPdf(sections).erreurs.includes('4.5 vide'));
  sections[2].texte = 'Texte';
  assert.ok(!verifierRcpPdf(sections).erreurs.includes('4.5 vide'));
});
