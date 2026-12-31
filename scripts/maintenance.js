// Exécution sur le poste qui héberge incidents_json et les lecteurs de Dispomed.
// Le transfert mensuel du catalogue lui-même reste une opération séparée.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { ROOT } from '../src/config.js';
import { telechargerAtc } from '../src/atc-ans.js';
import { createPool } from '../src/db.js';

const { values } = parseArgs({ options: { appliquer: { type: 'boolean' } } });
const mode = values.appliquer ? ['--appliquer'] : [];
const adresse = (app) => execFileSync('heroku', ['config:get', 'DATABASE_URL', '-a', app],
  { encoding: 'utf8', timeout: 30000 }).trim();
const url = adresse('medipile');
if (!/^postgres(ql)?:\/\//.test(url) || url !== adresse('dispomed')) {
  throw new Error('Base partagée non confirmée');
}
const production = { DATABASE_URL: url, PG_SSL: 'true' };
const local = { DATABASE_URL: 'postgres://localhost:5432/incidents_json', PG_SSL: 'false' };
const pool = createPool({ connectionString: url, ssl: { rejectUnauthorized: false }, statement_timeout: 60000 });
const echecs = [];

function lancer(cible, script, args = mode, input) {
  const etape = (cible === local ? 'Local' : 'Heroku') + ' · ' + script;
  console.log('\n' + etape);
  const resultat = spawnSync(process.execPath, ['scripts/' + script + '.js', ...args], {
    cwd: ROOT, env: { ...process.env, ...cible }, input,
    stdio: [input ? 'pipe' : 'inherit', 'inherit', 'inherit'], timeout: 3600000,
  });
  if (resultat.error) throw resultat.error;
  if (resultat.status !== 0) echecs.push(etape);
}

async function documents() {
  lancer(production, 'collect-documents', values.appliquer ? [] : ['--dry-run']);
  // Reprendre aussi un fichier reçu avant une interruption. Éviter les
  // reconstructions complètes, les purges et les réécritures de fiches en ligne.
  const { rows } = await pool.query(`
    SELECT DISTINCT d.code_cis, d.document_type='rcp_notice' AS pdf
    FROM dbpm.cis_documents d JOIN dbpm.cis_bdpm m USING(code_cis)
    WHERE m.etat_commercialisation='Commercialisée'
      AND d.document_type IN ('rcp','rcp_notice','notice')
      AND (d.document_type <> 'notice' OR d.last_updated > now() - interval '90 days')
      AND (d.html_content <> '' OR d.file_path <> '')
      AND NOT EXISTS (SELECT 1 FROM docs.document_parse p WHERE p.code_cis=d.code_cis
        AND p.document_type=CASE WHEN d.document_type='rcp_notice' THEN 'rcp' ELSE d.document_type END)
      AND NOT EXISTS (SELECT 1 FROM docs.rcp_sections s WHERE s.code_cis=d.code_cis
        AND s.document_type=CASE WHEN d.document_type='rcp_notice' THEN 'rcp' ELSE d.document_type END)`);
  for (const pdf of [false, true]) {
    const codes = rows.filter(row => row.pdf === pdf).map(row => row.code_cis);
    if (!codes.length) continue;
    console.log(codes.length, pdf ? 'PDF en attente' : 'spécialités HTML en attente');
    if (values.appliquer) {
      lancer(production, pdf ? 'build-pdf-sections' : 'build-sections',
        ['--cis', codes.join(','), ...(pdf ? ['--renouveler', '--manquants'] : ['--manquants'])]);
    }
  }
  lancer(production, 'rapatrier-documents');
}

const client = await pool.connect();
try {
  const { rows: [verrou] } = await client.query("SELECT pg_try_advisory_lock(hashtext('medipile.maintenance')) AS acquis");
  if (!verrou.acquis) throw new Error('Maintenance déjà en cours');
  const dossier = path.join(ROOT, '.cache/ansm');
  await mkdir(dossier, { recursive: true });
  const fichier = path.join(dossier, 'dernier-telechargement.txt');
  const reponse = await fetch('https://base-donnees-publique.medicaments.gouv.fr/download/CIS_InfoImportantes.txt',
    { signal: AbortSignal.timeout(60000), redirect: 'error' });
  if (!reponse.ok) throw new Error('BDPM HTTP ' + reponse.status);
  await writeFile(fichier, Buffer.from(await reponse.arrayBuffer()));
  for (const cible of [local, production]) lancer(cible, 'actualiser-ansm', ['--fichier', fichier]);
  if (values.appliquer && !echecs.length) {
    for (const cible of [local, production]) lancer(cible, 'actualiser-ansm', ['--fichier', fichier, ...mode]);
  }
  await documents();
  lancer(production, 'renouveler-documents');
  try {
    const source = await telechargerAtc();
    for (const cible of [local, production]) lancer(cible, 'actualiser-atc', ['--ans-stdin', ...mode], source);
  } catch (err) {
    console.error('Maintenance ATC interrompue', err.message);
    echecs.push('ATC');
  }
  for (const cible of [local, production]) lancer(cible, 'check-donnees', []);
  if (echecs.length) throw new Error('Étapes à vérifier : ' + echecs.join(', '));
} finally {
  client.release(true);
  await pool.end();
}
