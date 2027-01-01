// La BDPM affiche un lien vide pour ces présentations. Le PDF français de
// l'EMA est commun à deux concentrations, chacune avec ses propres notices.
const PRESENTATIONS = new Map([
  ['67088865', 'AMGEVITA 80 mg, solution injectable en seringue préremplie (0,8 mL)'],
  ['67755508', 'AMGEVITA 40 mg, solution injectable en stylo prérempli (0,4 mL)'],
  ['69065452', 'AMGEVITA 80 mg, solution injectable en stylo prérempli (0,8 mL)'],
]);

export function repliEma(cis, page) {
  const nom = PRESENTATIONS.get(cis);
  if (!nom || !page.includes(`aria-label="Titre du medicamant ${nom}"`) || !/href=""\s+target="_blank">Vers le RCP et la notice/i.test(page)) return null;
  return 'https://www.ema.europa.eu/fr/documents/product-information/amgevita-epar-product-information_fr.pdf';
}

export function titreAmgevita(nom) {
  return nom?.match(/^(AMGEVITA \d+ mg, solution injectable en (?:stylo prérempli|seringue préremplie)) \(0,\d mL\)$/)?.[1] ?? null;
}

// Une notice par dispositif, parfois commune à plusieurs doses. Vérifier la
// dose ET le volume dans la composition, jamais sur une simple mention.
export function blocAmgevita(blocs, nom, type) {
  const titre = titreAmgevita(nom);
  if (!titre) return null;
  const normaliser = texte => texte.toLowerCase().replace(/, /g, ' ').replace(/\s+/g, ' ');
  const dose = nom.match(/(\d+) mg,/)[1];
  const volume = nom.match(/\((0,\d) mL\)/)[1];
  const correspond = new RegExp('\\b' + dose + " mg d['’]adalimumab dans " + volume + ' ml\\b');
  const candidats = blocs.filter(bloc => {
    const texte = normaliser(bloc);
    if (!texte.slice(0, 400).includes(normaliser(titre))) return false;
    if (type === 'notice') {
      const composition = texte.match(/ce que contient amgevita (.{1,450}?)les autres composants/);
      return composition && correspond.test(composition[1]);
    }
    const composition = texte.indexOf('composition qualitative');
    if (composition < 0) return false;
    const debut = texte.indexOf(normaliser(titre), composition);
    return debut >= 0 && correspond.test(texte.slice(debut).split(' amgevita ')[0]);
  });
  if (candidats.length !== 1) throw new Error('Présentation AMGEVITA non confirmée · ' + type);
  return candidats[0];
}
