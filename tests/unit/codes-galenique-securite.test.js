import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { lireCode } from '../../src/codes.js';
import { getSecabilite, lireSecabilite, secabiliteDeForme, secabiliteDeNom } from '../../src/galenique.js';
import { lireInfo } from '../../src/securite.js';
import { signaletique } from '../../src/signaletique.js';

describe('lireCode', () => {
  it('reconnaît CIP 13 et CIP 7', () => {
    assert.deepEqual(lireCode('3400934071485'), { type: 'cip13', code: '3400934071485' });
    assert.deepEqual(lireCode(' 3400 9340 71485 '), { type: 'cip13', code: '3400934071485' });
    assert.deepEqual(lireCode('3407148'), { type: 'cip7', code: '3407148' });
  });

  it('lit le CIP 13 dans la chaîne GS1 du Datamatrix', () => {
    assert.deepEqual(lireCode('010340093407148517271231101234AB'), { type: 'cip13', code: '3400934071485' });
    assert.deepEqual(lireCode('(01)03400934071485(17)271231(10)LOT1'), { type: 'cip13', code: '3400934071485' });
    assert.deepEqual(lireCode(']d201034009340714851727\u001d10LOT'), { type: 'cip13', code: '3400934071485' });
    assert.deepEqual(lireCode('03400934071485'), { type: 'cip13', code: '3400934071485' });
  });

  it('laisse passer ce qui n’est pas un code', () => {
    for (const saisie of ['doliprane 1000', '1000', '12345678', '0123456789012', '', null]) {
      assert.equal(lireCode(saisie), null, String(saisie));
    }
  });
});

describe('lireSecabilite', () => {
  it('sécable, quadrisécable, non sécable', () => {
    assert.equal(lireSecabilite('Comprimé pelliculé sécable.').valeur, 'secable');
    assert.equal(lireSecabilite('Comprimé quadrisécable.').valeur, 'quadrisecable');
    assert.equal(lireSecabilite('Comprimé rond, non sécable, gravé « 10 ».').valeur, 'non-secable');
    assert.equal(lireSecabilite('Comprimé blanc. Le comprimé peut être divisé en doses égales.').valeur, 'doses-egales');
  });

  it('une barre non fonctionnelle l’emporte sur « sécable »', () => {
    const texte = 'Comprimé sécable. La barre de cassure n’est pas destinée à briser le comprimé.';
    const lu = lireSecabilite(texte);
    assert.equal(lu.valeur, 'barre-inactive');
    assert.match(lu.phrase, /n’est pas destinée/);
    assert.equal(
      lireSecabilite('La barre de cassure permet seulement de faciliter la prise du comprimé, elle ne le divise pas en doses égales.').valeur,
      'prise-seule',
    );
  });

  it('formulations rencontrées : pluriel, « parties égales », « peut-être », négations', () => {
    assert.equal(lireSecabilite('Comprimé. Les comprimés peuvent être divisés en deux parties égales.').valeur, 'doses-egales');
    assert.equal(lireSecabilite('Comprimé blanc, rond. Le comprimé peut-être divisé en doses égales.').valeur, 'doses-egales');
    assert.equal(lireSecabilite('La barre de cassure n’est là que pour faciliter la prise du comprimé, elle ne le divise pas en deux-demi doses égales.').valeur, 'prise-seule');
    assert.equal(lireSecabilite('Les comprimés pelliculés 10 mg et 20 mg ne sont pas sécables.').valeur, 'non-secable');
  });

  it('lit la consigne des rubriques 4.2 et 4.4, et dit d’où vient la phrase', () => {
    const lu = lireSecabilite('Comprimé.', { '4.2': 'Voie orale. Les comprimés doivent être avalés entiers et ne doivent pas être divisés, mâchés ou écrasés.' });
    assert.equal(lu.valeur, 'ne-pas-couper');
    assert.equal(lu.rubrique, '4.2');
    assert.match(lu.phrase, /^Les comprimés doivent/);
    assert.equal(lireSecabilite(null, { '4.4': 'Ils ne doivent être ni mâchés, ni écrasés ni cassés avant ingestion.' }).valeur, 'ne-pas-couper');
    assert.equal(lireSecabilite(null, { '4.2': 'Ne pas tenter de diviser le comprimé.' }).valeur, 'ne-pas-couper');
    assert.equal(lireSecabilite(null, { '4.2': 'La barre de cassure n’est pas destinée à diviser le comprimé.' }).valeur, 'barre-inactive');
    assert.equal(lireSecabilite('Comprimé sécable.').rubrique, '3');
  });

  it('une dose divisée n’est pas un comprimé qu’on coupe', () => {
    const consignes = {
      '4.2': 'La posologie doit être divisée par deux chez l’insuffisant rénal. La dose ne doit pas être divisée en deux prises. '
        + 'Un comprimé sécable à 100 mg est disponible.',
    };
    assert.equal(lireSecabilite('Comprimé.', consignes), null);
  });

  it('signale une consigne qui contredit la rubrique 3', () => {
    assert.equal(lireSecabilite('Comprimé sécable.', { '4.2': 'Le comprimé ne doit pas être cassé.' }).valeur, 'conflit');
  });

  it('distingue une barre sans consigne et un RCP qui se contredit', () => {
    assert.equal(lireSecabilite('Comprimé jaune, rond et convexe, présentant une barre de cassure.'), null);
    assert.equal(lireSecabilite('50 mg : comprimés non sécables. 100 mg : comprimés sécables.').valeur, 'conflit');
    assert.equal(lireSecabilite(null), null);
  });
});

describe('lireSecabilite : tournures relevées dans les RCP', () => {
  const valeur = (texte, consignes) => lireSecabilite(texte, consignes)?.valeur ?? null;

  it('sécable : un adverbe, un autre verbe', () => {
    assert.equal(valeur('Les comprimés possèdent une barre de sécabilité sur une face et peuvent ainsi être divisés en deux doses égales.'), 'doses-egales');
    assert.equal(valeur('Comprimé. Le comprimé peut être fractionné en deux parties égales.'), 'doses-egales');
    assert.equal(valeur('Comprimé. Le comprimé peut être divisé en 2 doses égales.'), 'doses-egales');
  });

  it('quadrisécable : la division en quatre, écrite sans le mot', () => {
    assert.equal(valeur('Le comprimé pelliculé peut être fractionné en quatre parties égales.'), 'quadrisecable');
    assert.equal(valeur('Le comprimé peut être divisé en deux ou quatre doses égales.'), 'quadrisecable');
    assert.equal(valeur('Le comprimé peut être divisé en 4 doses égales.'), 'quadrisecable');
    assert.equal(valeur('Le comprimé peut être divisé en quarts de doses égales.'), 'quadrisecable');
  });

  it('barre de prise seule', () => {
    for (const phrase of [
      'La barre de confort n’est là que pour faciliter la prise du comprimé et ne permet pas de diviser le comprimé en deux doses égales.',
      "La ligne de démarcation ne sert qu'à permettre la rupture pour faciliter la déglutition et non à diviser en parts égales.",
      'La barre de cassure n’est là que pour faciliter la prise du comprimé, elle ne le divise pas en deux demi-doses.',
      'La barre de cassure n’est là que pour faciliter la prise du comprimé, elle ne le divise pas en dose égale.',
      'La barre de cassure sert à faciliter la prise par 1/2 comprimé, mais ne sert pas à diviser en 2 doses égales.',
      'La barre de cassure est présente uniquement pour casser le comprimé afin de faciliter la déglutition, et ne divise pas le comprimé en deux parties égales.',
      'La barre de cassure sert uniquement à casser les comprimés afin de faciliter la déglutition et non pas à les diviser en doses égales.',
    ]) {
      assert.equal(valeur(`Comprimé pelliculé avec barre de cassure. ${phrase}`), 'prise-seule', phrase);
    }
  });

  it('ne confond pas absence de fonction et aide à la prise', () => {
    for (const phrase of [
      'La ligne de séparation n’est pas destinée à casser le comprimé.',
      'La barre de cassure n’est pas destinée à fractionner le comprimé.',
      'Cette barre n’est pas destiné à casser le comprimé.',
    ]) {
      assert.equal(valeur(phrase), 'barre-inactive', phrase);
    }
  });

  it('ne transforme pas une négation en permission de diviser', () => {
    const texte = 'La barre permet seulement de faciliter la prise du comprimé.';
    for (const mot of ['demi-doses', 'demi‑doses']) {
      const phrase = `Le comprimé ne peut être divisé en deux ${mot} égales.`;
      assert.equal(valeur(texte, { '4.2': phrase }), 'prise-seule');
    }
    assert.equal(valeur('Le comprimé peut être divisé en deux doses.'), 'secable');
  });

  it('ne reprend pas les consignes d’un autre dosage', () => {
    const texte = 'Test 5 mg comprimé blanc. Test 10 mg comprimé rose. Le comprimé peut être divisé en doses égales. '
      + 'Test 1 000 mg comprimé sécable. Le comprimé peut être divisé en quatre parties égales.';
    const consignes = { '4.2': 'Le comprimé de 10 mg peut être divisé en doses égales.' };
    assert.equal(lireSecabilite(texte, consignes, 'Test 5 mg, comprimé'), null);
    assert.equal(lireSecabilite(texte, consignes, 'Test 10 mg, comprimé').valeur, 'doses-egales');
    assert.equal(lireSecabilite(texte, consignes, 'Test 1000 mg, comprimé').valeur, 'quadrisecable');
  });

  it('conserve l’aide à la prise si la restriction ne vise que les doses égales', () => {
    const texte = 'La barre permet seulement de faciliter la prise du comprimé et n’est pas destinée à briser le comprimé en deux doses égales.';
    assert.equal(valeur(texte), 'prise-seule');
  });

  it('la consigne écrite en rubrique 3', () => {
    const lu = lireSecabilite('Comprimé orodispersible rond. Le comprimé ne doit pas être divisé.');
    assert.equal(lu.valeur, 'ne-pas-couper');
    assert.equal(lu.rubrique, '3');
  });

  it('la couleur « blanc cassé » n’est pas une consigne', () => {
    assert.equal(valeur('Comprimé ni rond ni ovale, blanc à blanc cassé, sans barre de cassure.'), null);
  });
});

describe('secabiliteDeNom', () => {
  it('lit la forme en fin de nom, pas le nom de marque', () => {
    assert.equal(secabiliteDeNom('MELOXICAM EG 15 mg, comprimé sécable').valeur, 'secable');
    assert.equal(secabiliteDeNom('NEBIVOLOL TEVA 5 mg, comprimé quadrisécable').valeur, 'quadrisecable');
    assert.equal(secabiliteDeNom('MELOXICAM EG 15 mg, comprimé'), null);
    assert.equal(secabiliteDeNom('SECABLE 5 mg, comprimé pelliculé'), null);
    assert.equal(secabiliteDeNom(null), null);
  });
});

describe('secabiliteDeForme', () => {
  it('lit la forme BDPM, sans citer de rubrique', () => {
    assert.deepEqual(secabiliteDeForme('comprimé pelliculé sécable'), { valeur: 'secable', phrase: 'comprimé pelliculé sécable', rubrique: null });
    assert.equal(secabiliteDeForme('comprimé quadrisécable').valeur, 'quadrisecable');
    assert.equal(secabiliteDeForme('comprimé pelliculé'), null);
    assert.equal(secabiliteDeForme(null), null);
  });
});

describe('lireInfo', () => {
  const html = "<a target='_blank'  title=Lien direct vers l'information importante sur le site de l'ANSM - Nouvelle fen&ecirc;tre href='https://ansm.sante.fr/actualites/tramadol'>Tramadol : moins de comprimés</a>";

  it('extrait intitulé et adresse ANSM', () => {
    assert.deepEqual(lireInfo(html), { intitule: 'Tramadol : moins de comprimés', url: 'https://ansm.sante.fr/actualites/tramadol' });
  });

  it('écarte une adresse hors des domaines autorisés', () => {
    const autre = "<a href='https://exemple.com/x'>Titre</a>";
    assert.deepEqual(lireInfo(autre), { intitule: 'Titre', url: null });
    assert.deepEqual(lireInfo("<a href='javascript:alert(1)'>Titre</a>"), { intitule: 'Titre', url: null });
  });
});

describe('bande : sécabilité et triangle noir', () => {
  const produit = { forme_pharmaceutique: 'comprimé pelliculé', commercialise: true, cip_products: [], surveillance_renforcee: true };
  const cases = signaletique(produit, { resume: [] }, null, false, null, 0, { valeur: 'secable', phrase: 'Comprimé sécable.', rubrique: '3' });

  it('ajoute la sécabilité à la forme, la phrase en infobulle', () => {
    const forme = cases.find((cas) => cas.cle === 'forme');
    assert.match(forme.valeur, /· Sécable$/);
    assert.match(forme.detail, /RCP 3 : « Comprimé sécable\. »/);
  });

  it('RCP muet : la forme BDPM dit « sécable », la bande le garde', () => {
    const sansRcp = signaletique({ ...produit, forme_pharmaceutique: 'comprimé pelliculé sécable' }, { resume: [] }, null, false);
    const forme = sansRcp.find((cas) => cas.cle === 'forme');
    assert.equal(forme.valeur, 'comprimé · Sécable');
    assert.equal(forme.detail, 'comprimé pelliculé sécable');
  });

  it('RCP et forme muets : le nom dit « sécable », la bande le garde', () => {
    const nomme = signaletique(
      { ...produit, forme_pharmaceutique: 'comprimé', denomination_medicament: 'MELOXICAM EG 15 mg, comprimé sécable' },
      { resume: [] }, null, false);
    assert.equal(nomme.find((cas) => cas.cle === 'forme').valeur, 'comprimé · Sécable');
  });

  it('un conflit bloque les deux replis BDPM et conserve les citations et le lien', async () => {
    const permission = 'Le comprimé peut être divisé en doses égales.';
    const restriction = 'Chaque comprimé doit être avalé sans être sucé, mâché ou cassé.';
    for (const numero of ['3', '4.2']) {
      const rows = [
        { numero: '3', position: 2, document_type: 'rcp', texte: 'Comprimé sécable.' },
        { numero: '4.2', position: 5, document_type: 'rcp', texte: restriction },
      ];
      const source = rows.find((ligne) => ligne.numero === numero);
      source.texte = `${permission} ${source.texte}`;
      const lu = await getSecabilite({ query: async () => ({ rows }) }, '60642949');
      const fiche = { ...produit, forme_pharmaceutique: 'comprimé sécable', denomination_medicament: 'TEST, comprimé sécable' };
      const bande = signaletique(fiche, { resume: [] }, null, false, null, 0, lu);
      const forme = bande.find((cas) => cas.cle === 'forme');
      assert.equal(forme.valeur, 'comprimé · Vérifier le RCP');
      assert.equal(forme.lien, '#rcp-5');
      assert.ok(forme.detail.includes(`RCP ${numero} : « ${permission} »`));
      assert.ok(forme.detail.includes(`RCP 4.2 : « ${restriction} »`));
    }
  });

  it('affiche le triangle noir après la forme', () => {
    const cles = cases.map((cas) => cas.cle);
    assert.ok(cles.indexOf('surveillance') > cles.indexOf('forme'));
  });
});
