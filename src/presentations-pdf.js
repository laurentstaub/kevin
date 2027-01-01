// Le même PDF Hyrimoz contient deux stylos 40 mg de concentrations
// différentes. Le titre du RCP seul ne les distingue pas.
export const STYLO = 'HYRIMOZ 40 mg, solution injectable en stylo prérempli';

export function blocHyrimoz(blocs, nom, type) {
  const volume = nom?.match(/^HYRIMOZ 40 mg, solution injectable en stylo prérempli \((0,[48]) mL\)$/)?.[1];
  if (!volume) return null;
  const titre = STYLO.toLowerCase();
  const trouves = blocs.filter(bloc => {
    const texte = bloc.toLowerCase().replace(/\s+/g, ' ');
    if (!texte.slice(0, 400).includes(titre)) return false;
    if (type === 'notice') return texte.slice(0, 400).includes(titre + ' adalimumab 40 mg/' + volume + ' ml');
    const composition = texte.split('composition qualitative et quantitative')[1];
    return composition?.replaceAll('’', "'").includes(titre + ' un stylo prérempli unidose de '
      + volume + " ml contient 40 mg d'adalimumab");
  });
  if (trouves.length !== 1) throw new Error('Présentation HYRIMOZ non confirmée · ' + type);
  return trouves[0];
}

// pdftotext -layout dissocie les exposants du tableau 1 (EMA, p. 3).
// Réunir uniquement les chiffres présents, dans l’ordre des colonnes.
export function exposantsVyjuvek(texte) {
  if (!/Vyjuvek 5×10/.test(texte)) return texte;
  const exposant = chiffre => chiffre === '8' ? '⁸' : '⁹';
  const rendu = texte
    .replace(/(×10)\s*([89])\s*\n +(< 0,2)\s*$/gm,
      (_, base, puissance, volume) => base + exposant(puissance) + '                     ' + volume)
    .replace(/^(.*×10 à < [\d,]+×10)\n +([89]) +([89])\n +(0,[46] à < [\d,]+) *$/gm,
      (_, doses, gauche, droite, volume) => (doses.replace('×10', '×10' + exposant(gauche)) + exposant(droite)).padEnd(79) + volume)
    .replace(/×10([89])(?!\d)/g, (_, chiffre) => '×10' + exposant(chiffre))
    .replace('Surface de la plaie (cm2)*', 'Surface de la plaie (cm²)*');
  if (/×10(?![⁸⁹])/.test(rendu)) throw new Error('Exposant Vyjuvek à vérifier');
  return rendu;
}
