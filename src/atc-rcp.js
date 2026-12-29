// Un code de classe ou un médicament cité plus loin ne classe pas la spécialité.
const FORME = /^[ABCDGHJLMNPRSV]\d{2}[A-Z]{2}\d{2}$/;

export function codeRcp(texte) {
  const contenu = texte.replace(/\s+/gu, ' ').trim().toUpperCase();
  if (!/^(?:CODE ATC|(?:CLASSE|GROUPE)\b)/.test(contenu)) return null;
  const mention = /\bCODE ATC *[:：-]? *([A-Z] *\d{2} *[A-Z] *[A-Z] *\d{2})(?=$|[ .,;)])/u.exec(contenu);
  if (!mention || mention.index > 350 || (contenu.match(/\bATC\b/g) || []).length !== 1) return null;
  const code = mention[1].replaceAll(' ', '');
  if (!FORME.test(code) || /\b(?:ANCIEN|AUTRE|EXEMPLE|COMPARATEUR|PAS DE)\b/.test(contenu.slice(0, mention.index))) return null;
  if ((contenu.match(/\b[A-Z] *\d{2} *[A-Z] *[A-Z] *\d{2}\b/g) || []).length !== 1) return null;
  return code;
}

export function correspondance(codes, texte) {
  const uniques = new Set(codes);
  if (uniques.size > 1) return null;
  const [medicam] = uniques;
  const code = codeRcp(texte);
  if (medicam) {
    if (!FORME.test(medicam) || (code && code !== medicam)) return null;
    return { code: medicam, source: 'medicam' };
  }
  return code ? { code, source: 'rcp_5.1' } : null;
}
