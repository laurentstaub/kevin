import { rubriqueReconnue } from './rcp-plan.js';

// Rubriques nécessaires aux accès rapides et aux deux lectures de la pharmacologie.
const ATTENDUES = ['4.2', '4.3', '4.5', '4.6', '4.8', '5.1', '5.2', '6.1'];

// Titres vérifiés dans les PDF français de l’EMA. Une autre édition ou un
// autre libellé doit repasser au contrôle. Aucun texte source n'est corrigé.
const TITRES_VERIFIES = new Map([
  ['6c00b01f2850f694c70200e8861766ba6eec4c34', ['4.8', 'Effets indisérables']], // Ifirmasta p. 7
  ['02cc513df5f637bdb2f23c9175d474bee9bb8f92', ['5.2', 'Propriétés pharmacodynamiques']], // Odomzo
  ['e0a534037a074ae68e7726e47642bde37c2885db', ['5.2', 'Propriétés pharmacodynamiques']], // Odomzo p. 18
  ['803c89997393709393f76008b044b7ee4b5d76ea', ['5.2', 'Propriétés pharmacodynamiques']], // Waylivra p. 16
]);

export function avecContenu(sections, numero) {
  return sections.some(item => (item.numero === numero || item.numero?.startsWith(numero + '.'))
    && (item.vide === undefined ? /[\p{L}\p{N}]/u.test(item.texte ?? '') : !item.vide));
}

export function verifierRcpPdf(sections, hash) {
  const erreurs = [];
  const atypiques = [];
  const confirmes = [];
  for (const numero of ATTENDUES) {
    const trouvees = sections.filter(section => section.numero === numero);
    const section = trouvees[0];
    if (!section) erreurs.push(numero + ' absente');
    else if (trouvees.length > 1) erreurs.push(numero + ' en double');
    else if (!avecContenu(sections, numero)) erreurs.push(numero + ' vide');
    else if (!rubriqueReconnue('rcp', numero, section.libelle)) {
      const confirme = TITRES_VERIFIES.get(hash);
      if (confirme && confirme[0] === numero && confirme[1] === section.libelle) {
        confirmes.push(numero + ' « ' + section.libelle + ' »');
        continue;
      }
      // Un fragment de filigrane est une erreur. Un libellé inhabituel peut
      // figurer tel quel dans le PDF et doit être vérifié, jamais réécrit.
      if (section.libelle.trim().length < 4) erreurs.push(numero + ' titre tronqué');
      else atypiques.push(numero + ' « ' + section.libelle + ' »');
    }
  }
  return { erreurs, atypiques, confirmes };
}

export async function auditerRcpPdf(pool) {
  // Inclure les échecs sans rubrique et les anciens découpages sans état.
  const { rows } = await pool.query(`
    SELECT code_cis, numero, libelle, texte !~ '[[:alnum:]]' AS vide, false AS indisponible, NULL AS hash
    FROM docs.rcp_sections WHERE source='bdpm_pdf' AND document_type='rcp'
      AND (position=0 OR numero=ANY($1) OR numero LIKE '4.5.%' OR numero LIKE '4.8.%')
    UNION ALL
    SELECT code_cis, NULL, NULL, NULL,
           statut='echec' AND m.etat_commercialisation='Non commercialisée', p.source_hash
    FROM docs.document_parse p LEFT JOIN dbpm.cis_bdpm m USING (code_cis)
      WHERE p.source='bdpm_pdf' AND p.document_type='rcp'
    ORDER BY code_cis`, [ATTENDUES]);
  const empreintes = new Map();
  const groupes = new Map();
  const indisponibles = new Set();
  for (const ligne of rows) {
    if (ligne.hash) empreintes.set(ligne.code_cis, ligne.hash);
    if (ligne.indisponible) indisponibles.add(ligne.code_cis);
    if (!groupes.has(ligne.code_cis)) groupes.set(ligne.code_cis, []);
    if (ligne.numero) groupes.get(ligne.code_cis).push(ligne);
  }
  const erreurs = [];
  const atypiques = [];
  const confirmes = [];
  const sansTexte = [];
  for (const [cis, sections] of groupes) {
    if (!sections.length && indisponibles.has(cis)) {
      sansTexte.push(cis);
      continue;
    }
    const bilan = verifierRcpPdf(sections, empreintes.get(cis));
    if (bilan.confirmes.length) confirmes.push(cis + ' ' + bilan.confirmes.join(', '));
    if (bilan.erreurs.length) erreurs.push(cis + ' ' + bilan.erreurs.join(', '));
    if (bilan.atypiques.length) atypiques.push(cis + ' ' + bilan.atypiques.join(', '));
  }
  return { total: groupes.size - sansTexte.length, erreurs, atypiques, confirmes, sansTexte };
}
