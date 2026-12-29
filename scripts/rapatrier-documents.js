// Ne recopier vers le poste de maintenance que les paires complètes manquantes.
// Aucun transfert inverse et aucune réécriture de document existant.
import { parseArgs } from 'node:util';
import { createPool } from '../src/db.js';

const { values } = parseArgs({ options: { appliquer: { type: 'boolean' } } });
const adresse = new URL(process.env.DATABASE_URL);
if (['localhost', '127.0.0.1'].includes(adresse.hostname) || process.env.PG_SSL !== 'true') {
  throw new Error('Source Heroku chiffrée requise');
}
const distant = createPool({ statement_timeout: 60000 });
const local = createPool({ connectionString: 'postgres://localhost:5432/incidents_json', ssl: false, statement_timeout: 60000 });
const tables = [
  ['dbpm.cis_documents', 'code_cis,document_type,html_content,file_path,last_updated'],
  ['docs.rcp_sections', 'code_cis,document_type,position,numero,libelle,profondeur,canonical,html,texte,source'],
  ['docs.document_parse', 'code_cis,document_type,source_hash,parser_version,section_count,statut,manquantes,parsed_at,source'],
];
const client = await local.connect();
try {
  const { rows } = await client.query(`SELECT code_cis,denomination_medicament FROM dbpm.cis_bdpm m
    WHERE NOT EXISTS (SELECT 1 FROM docs.document_parse p WHERE p.code_cis=m.code_cis)
      AND NOT EXISTS (SELECT 1 FROM docs.rcp_sections s WHERE s.code_cis=m.code_cis)
      AND NOT EXISTS (SELECT 1 FROM dbpm.cis_documents d WHERE d.code_cis=m.code_cis
        AND d.document_type IN ('rcp','notice','rcp_notice'))`);
  const { rows: cibles } = await distant.query(`
    SELECT m.code_cis FROM dbpm.cis_bdpm m
    JOIN jsonb_to_recordset($1) AS locaux(code_cis text,denomination_medicament text)
      USING(code_cis,denomination_medicament)
    JOIN docs.document_parse p USING(code_cis)
    WHERE p.document_type IN ('rcp','notice') AND p.statut='ok'
    GROUP BY m.code_cis HAVING count(*)=2`, [JSON.stringify(rows)]);
  console.log(cibles.length, 'paires complètes à rapatrier');
  if (values.appliquer) {
    for (let index = 0; index < cibles.length; index += 10) {
      const codes = cibles.slice(index, index + 10).map(item => item.code_cis);
      const { rows: [lot] } = await distant.query('SELECT ' + tables.map(([table, champs], rang) =>
        `(SELECT json_agg(doc) FROM (SELECT ${champs} FROM ${table}
          WHERE code_cis=ANY($1) AND document_type IN ('rcp','notice','rcp_notice')) doc) AS lot${rang}`).join(','), [codes]);
      await client.query('BEGIN');
      for (const [rang, [table, champs]] of tables.entries()) {
        await client.query(`INSERT INTO ${table} (${champs}) SELECT ${champs}
          FROM jsonb_populate_recordset(NULL::${table},$1)`, [JSON.stringify(lot['lot' + rang])]);
      }
      const { rows: [bilan] } = await client.query(`SELECT count(*)::int AS nombre FROM docs.document_parse p
        WHERE code_cis=ANY($1) AND statut='ok' AND document_type IN ('rcp','notice')
          AND section_count=(SELECT count(*) FROM docs.rcp_sections s
            WHERE s.code_cis=p.code_cis AND s.document_type=p.document_type)
          AND EXISTS (SELECT 1 FROM dbpm.cis_documents d WHERE d.code_cis=p.code_cis
            AND d.document_type IN (p.document_type,'rcp_notice'))`, [codes]);
      if (bilan.nombre !== codes.length * 2) throw new Error('Lot incomplet');
      await client.query('COMMIT');
      console.log(index + codes.length, 'paires vérifiées');
    }
  }
} catch (err) {
  await client.query('ROLLBACK');
  throw err;
} finally {
  client.release();
  await Promise.all([local.end(), distant.end()]);
}
