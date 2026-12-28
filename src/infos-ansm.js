import { lireInfo } from './securite.js';

function dateValide(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const valeur = new Date(date);
  return Number.isFinite(valeur.getTime()) && valeur.toISOString().startsWith(date);
}

/** CIS_InfoImportantes est généré en direct, indépendamment du lot mensuel. */
export function lireInfosAnsm(octets) {
  const contenu = new TextDecoder('utf-8', { fatal: true }).decode(octets);
  const lignes = contenu.replace(/(?:\r?\n)+$/, '').split(/\r?\n/);
  const uniques = new Set(lignes);
  if (uniques.size !== lignes.length) throw new Error('Lignes ANSM en double');
  return lignes.map((ligne, index) => {
    const champs = ligne.split('\t');
    const [cis, debut, fin, html] = champs;
    if (champs.length !== 4 || !/^\d{8}$/.test(cis) || !dateValide(debut)
      || (fin && (!dateValide(fin) || fin < debut)) || !lireInfo(html)?.url) {
      throw new Error(`Ligne ANSM invalide ou lien non reconnu à la ligne ${index + 1}`);
    }
    return { cis, debut, fin: fin || null, html };
  });
}

/** Une régression doit être examinée avant tout remplacement de la table partagée. */
export function verifierImport({ rattachees, apres, ancienne, recente, ignores }) {
  if (!recente || apres < 5000 || apres < rattachees * 0.8) throw new Error('Volume ANSM insuffisant');
  if (ancienne && recente < ancienne) throw new Error('Fichier ANSM plus ancien que la base');
  // Le fichier contient aussi l'historique de CIS sortis du catalogue (environ 22 % en décembre 2026).
  if (ignores > (apres + ignores) * 0.30) throw new Error('Trop de lignes sans spécialité BDPM correspondante');
}

export async function synchroniserInfos(pool, lignes, appliquer = false) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    if (appliquer) await client.query('LOCK TABLE dbpm.cis_infos_importantes IN SHARE ROW EXCLUSIVE MODE');
    await client.query(`
      CREATE TEMP TABLE nouvelles_infos ON COMMIT DROP AS
      SELECT cis AS code_cis, debut AS date_debut_securite, fin AS date_fin_securite, html AS texte_securite
      FROM jsonb_to_recordset($1::jsonb) AS source(cis text, debut timestamp, fin timestamp, html text)
      JOIN dbpm.cis_bdpm ON code_cis = cis`, [JSON.stringify(lignes)]);
    const { rows: [bilan] } = await client.query(`
      SELECT count(*)::int AS apres, max(date_debut_securite)::date::text AS recente,
             $1::int - count(*)::int AS ignores,
             (SELECT count(*)::int FROM dbpm.cis_infos_importantes) AS avant,
             (SELECT count(*)::int FROM dbpm.cis_infos_importantes JOIN dbpm.cis_bdpm USING (code_cis)) AS rattachees,
             (SELECT max(date_debut_securite)::date::text FROM dbpm.cis_infos_importantes) AS ancienne,
             (SELECT count(*)::int FROM (
                SELECT * FROM nouvelles_infos EXCEPT ALL
                SELECT code_cis, date_debut_securite, date_fin_securite, texte_securite
                FROM dbpm.cis_infos_importantes
              ) ajouts) AS ajouts
      FROM nouvelles_infos`, [lignes.length]);
    verifierImport(bilan);
    const changement = bilan.ajouts > 0 || bilan.apres !== bilan.avant;
    if (appliquer && changement) {
      await client.query(`
        CREATE TABLE IF NOT EXISTS dbpm.cis_infos_importantes__prev AS
          SELECT * FROM dbpm.cis_infos_importantes WITH NO DATA;
        DELETE FROM dbpm.cis_infos_importantes__prev;
        INSERT INTO dbpm.cis_infos_importantes__prev SELECT * FROM dbpm.cis_infos_importantes;
        DELETE FROM dbpm.cis_infos_importantes;
        INSERT INTO dbpm.cis_infos_importantes (code_cis, date_debut_securite, date_fin_securite, texte_securite)
          SELECT * FROM nouvelles_infos`);
    }
    await client.query(appliquer ? 'COMMIT' : 'ROLLBACK');
    return { ...bilan, changement };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
