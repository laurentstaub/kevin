import { writeFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ROOT } from '../src/config.js';
import { createPool } from '../src/db.js';
import { correspondance } from '../src/atc-rcp.js';
import { completerAtc, lireAtc, telechargerAtc } from '../src/atc-ans.js';

const { values } = parseArgs({ options: {
  appliquer: { type: 'boolean' }, libelles: { type: 'boolean' },
  attendus: { type: 'string' }, 'ans-stdin': { type: 'boolean' },
} });
const attendus = values.attendus === undefined ? undefined : Number(values.attendus);
const dossier = path.join(ROOT, '.cache/medicam');

async function lireProduits() {
  // Utiliser le même lecteur Medic'AM que Dispomed, sans reconstruire ni vider ref.
  const scraper = process.env.INCIDENT_SCRAPER || path.resolve(ROOT, '../00_dispomed/incident_scraper');
  const { telecharger } = await import(path.join(scraper, 'src/db/medicam_source.js'));
  const { trouverEntete, lireLigne } = await import(path.join(scraper, 'src/db/medicam.js'));
  const xlsx = createRequire(path.join(scraper, 'package.json'))('xlsx');
  const fichiers = await telecharger({ dossier, annees: 2 });
  const produits = new Map();
  for (const fichier of fichiers.sort()) {
    const classeur = xlsx.readFile(fichier);
    let total = 0;
    for (const feuille of Object.values(classeur.Sheets)) {
      const lignes = xlsx.utils.sheet_to_json(feuille, { header: 1, raw: false, defval: '' });
      const entete = trouverEntete(lignes);
      if (!entete) continue;
      for (const ligne of lignes.slice(entete.ligne + 1)) {
        const produit = lireLigne(ligne, entete.colonnes);
        if (produit) {
          produits.set(produit.cip13, produit.atc5);
          total++;
        }
      }
    }
    if (total < 5000) throw new Error('Medic’AM incomplet : ' + path.basename(fichier));
  }
  if (produits.size < 5000) throw new Error('Medic’AM absent ou incomplet');
  console.log(produits.size, 'CIP13');
  return { produits, fichiers };
}

async function rattacher(client, { produits, fichiers }) {
  const { rows } = await client.query(`
    SELECT m.code_cis, a.atc_code, a.source, extract(year FROM m.date_amm)::int annee,
      coalesce(p.cip, '{}') cip,
      coalesce((SELECT string_agg(texte, ' ') FROM docs.rcp_sections s
        WHERE s.code_cis=m.code_cis AND document_type='rcp' AND numero='5.1'), '') texte
    FROM dbpm.cis_bdpm m LEFT JOIN ref.cis_atc_mapping a USING(code_cis)
    LEFT JOIN (SELECT code_cis, array_agg(DISTINCT code_cip13) cip FROM dbpm.cis_cip_bdpm GROUP BY code_cis) p USING(code_cis)
    WHERE (a.source IS NULL OR a.source='rcp_5.1') AND m.etat_commercialisation='Commercialisée'`);
  const ajouts = [];
  const noeuds = new Map();
  const divergences = [];
  for (const row of rows) {
    const codes = row.cip.map(cip => produits.get(cip)).filter(Boolean);
    const choix = correspondance(codes, row.texte);
    if (!choix || (row.atc_code && row.atc_code !== choix.code)) {
      if (row.atc_code || codes.length) divergences.push(row.code_cis);
      continue;
    }
    if (row.source === choix.source) continue;
    ajouts.push({ cis: row.code_cis, ...choix, annee: row.annee });
    const longueurs = [1, 3, 4, 5, 7];
    for (const [index, longueur] of longueurs.entries()) {
      const code = choix.code.slice(0, longueur);
      noeuds.set(code, { code, niveau: index + 1,
        parent: index ? code.slice(0, longueurs[index - 1]) : null });
    }
  }
  console.log(ajouts.length, 'rattachements dont', ajouts.filter(item => item.source === 'medicam').length,
    'Medic’AM ·', divergences.length, 'cas à revoir laissés inchangés');
  if (divergences.length) console.log('CIS à vérifier', divergences.join(', '));
  if (ajouts.length) {
    const fichier = path.join(dossier, 'bilan-' + Date.now() + '.json');
    await writeFile(fichier, JSON.stringify({ appliquer: !!values.appliquer, fichiers, ajouts, divergences }, null, 2));
    console.log('Propositions', fichier);
  }
  if (values.appliquer && ajouts.length) {
    await client.query(`INSERT INTO ref.atc_classification(atc_code,atc_label,atc_level,parent_atc_code)
      SELECT code,code,niveau,parent FROM jsonb_to_recordset($1)
      AS n(code text,niveau int,parent text) ON CONFLICT DO NOTHING`, [JSON.stringify([...noeuds.values()])]);
    const resultat = await client.query(`INSERT INTO ref.cis_atc_mapping AS ancien(code_cis,atc_code,source)
      SELECT cis,code,source FROM jsonb_to_recordset($1) AS n(cis text,code text,source text)
      ON CONFLICT(code_cis) DO UPDATE SET source=excluded.source
      WHERE ancien.source='rcp_5.1' AND ancien.atc_code=excluded.atc_code AND excluded.source='medicam'`, [JSON.stringify(ajouts)]);
    if (resultat.rowCount !== ajouts.length) throw new Error('Rattachements incomplets');
  }
}

// La maintenance transmet le même document FHIR aux deux bases.
const edition = lireAtc(JSON.parse(values['ans-stdin'] ? await text(process.stdin) : await telechargerAtc()));
const medicam = values.libelles ? null : await lireProduits();
const pool = createPool({ statement_timeout: 60000 });
const client = await pool.connect();
try {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  await client.query("SET LOCAL lock_timeout = '5s'");
  if (medicam) await rattacher(client, medicam);
  const bilan = await completerAtc(client, edition, values.appliquer, attendus);
  await client.query(values.appliquer ? 'COMMIT' : 'ROLLBACK');
  console.log('ANS', edition.version, 'révision', edition.revision, bilan.nouvelle ? '(nouvelle édition)' : '',
    bilan.nombre, values.appliquer ? 'libellés complétés' : 'libellés proposés');
  if (bilan.absents.length) console.log('Codes laissés en attente', bilan.absents.length, bilan.absents.join(', '));
} catch (err) {
  await client.query('ROLLBACK');
  throw err;
} finally {
  client.release();
  await pool.end();
}
