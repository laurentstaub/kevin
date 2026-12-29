import { rubriqueReconnue } from './rcp-plan.js';

// Rubriques nécessaires aux accès rapides et aux deux lectures de la pharmacologie.
const ATTENDUES = ['4.2', '4.3', '4.5', '4.6', '4.8', '5.1', '5.2', '6.1'];

export function verifierRcpPdf(sections) {
  const erreurs = [];
  const atypiques = [];
  for (const numero of ATTENDUES) {
    const trouvees = sections.filter(section => section.numero === numero);
    const section = trouvees[0];
    if (!section) erreurs.push(numero + ' absente');
    else if (trouvees.length > 1) erreurs.push(numero + ' en double');
    else if (section.vide ?? !section.texte.trim()) erreurs.push(numero + ' vide');
    else if (!rubriqueReconnue('rcp', numero, section.libelle)) {
      // Un fragment de filigrane est une erreur. Un libellé inhabituel peut
      // figurer tel quel dans le PDF et doit être vérifié, jamais réécrit.
      if (section.libelle.trim().length < 4) erreurs.push(numero + ' titre tronqué');
      else atypiques.push(numero + ' « ' + section.libelle + ' »');
    }
  }
  return { erreurs, atypiques };
}

export async function auditerRcpPdf(pool) {
  // Inclure les échecs sans rubrique et les anciens découpages sans état.
  const { rows } = await pool.query(`
    SELECT code_cis, numero, libelle, btrim(texte) = '' AS vide, false AS indisponible
    FROM docs.rcp_sections WHERE source='bdpm_pdf' AND document_type='rcp'
      AND (position=0 OR numero=ANY($1))
    UNION ALL
    SELECT code_cis, NULL, NULL, NULL,
           statut='echec' AND m.etat_commercialisation='Non commercialisée'
    FROM docs.document_parse p LEFT JOIN dbpm.cis_bdpm m USING (code_cis)
      WHERE p.source='bdpm_pdf' AND p.document_type='rcp'
    ORDER BY code_cis`, [ATTENDUES]);
  const groupes = new Map();
  const indisponibles = new Set();
  for (const ligne of rows) {
    if (ligne.indisponible) indisponibles.add(ligne.code_cis);
    if (!groupes.has(ligne.code_cis)) groupes.set(ligne.code_cis, []);
    if (ligne.numero) groupes.get(ligne.code_cis).push(ligne);
  }
  const erreurs = [];
  const atypiques = [];
  const sansTexte = [];
  for (const [cis, sections] of groupes) {
    if (!sections.length && indisponibles.has(cis)) {
      sansTexte.push(cis);
      continue;
    }
    const bilan = verifierRcpPdf(sections);
    if (bilan.erreurs.length) erreurs.push(cis + ' ' + bilan.erreurs.join(', '));
    if (bilan.atypiques.length) atypiques.push(cis + ' ' + bilan.atypiques.join(', '));
  }
  return { total: groupes.size - sansTexte.length, erreurs, atypiques, sansTexte };
}
