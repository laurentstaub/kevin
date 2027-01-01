import { repliEma, titreAmgevita } from '../src/amgevita.js';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { ROOT, config } from '../src/config.js';
import { createPool } from '../src/db.js';
import { safeDocumentUrl } from '../src/sanitize.js';
import { pdfEnDocuments } from '../src/pdf.js';
import { splitDocument } from '../src/split.js';
import { VERSION_PDF } from '../src/renouvellement.js';
import { verifierRcpPdf } from '../src/controle-pdf.js';

/**
 * Découpe en rubriques les RCP qui n'existent qu'en PDF EMA (procédure centralisée).
 * Le `file_path` en base ne pointe sur rien : simple drapeau « PDF seulement » ;
 * le vrai lien se lit sur la fiche document de la BDPM.
 *
 *   npm run build-pdf-sections                # incrémental
 *   npm run build-pdf-sections -- --limit 20  # échantillon
 *   npm run build-pdf-sections -- --dry-run   # mesurer sans écrire en base
 *   npm run build-pdf-sections -- --all       # rejouer tout
 *   npm run build-pdf-sections -- --cis 62474215,66747729 --all   # rejouer ceux-là
 *   npm run build-pdf-sections -- --renouveler --cis 62474215   # relire la fiche et le PDF
 *   npm run build-pdf-sections -- --reparer-rcp --cis 69536790  # même PDF, sans toucher à la notice
 * Cache (.cache/pdf) des liens et des PDF : une reprise ne redemande rien.
 */

const execFileP = promisify(execFile);

const args = process.argv.slice(2);
const flag = (option) => args.includes(`--${option}`);
const valeur = (option, defaut) => {
  const i = args.indexOf(`--${option}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : defaut;
};

const TOUT = flag('all');
const MANQUANTS = flag('manquants');
const RENOUVELER = flag('renouveler');
const SEC = flag('dry-run');
const REPARER = flag('reparer-rcp');
const LIMITE = Number.parseInt(valeur('limit', ''), 10) || null;
const CIS = valeur('cis', '')
  .split(',')
  .map((cis) => cis.trim())
  .filter(Boolean);
const PAUSE = Number.parseInt(valeur('pause', '400'), 10); // ms entre deux fiches BDPM
if (REPARER && (!CIS.length || MANQUANTS || RENOUVELER || TOUT || LIMITE || CIS.some(cis => !/^\d{8}$/.test(cis)))) {
  throw new Error('Réparation ciblée : préciser uniquement --cis et éventuellement --dry-run');
}
// L'EMA limite plus durement le débit que la BDPM.
let pausePdf = Number.parseInt(valeur('pause-pdf', '1000'), 10);
const PAUSE_PDF_MAX = 8000;
const TENTATIVES = 6;
// Au-delà, l'EMA refuse tout : inutile d'insister.
const ABANDONS_AVANT_ARRET = 40;
const CACHE = path.join(process.env.MEDIPILE_CACHE || path.join(ROOT, '.cache'), 'pdf');
const LIENS = path.join(CACHE, 'liens.json');

const UA = { 'User-Agent': 'dr-kevin/2.0 (découpage de RCP, usage interne)' };

const empreinte = (buf) => createHash('sha1').update(buf).digest('hex');
const dormir = (ms) => new Promise((reveil) => setTimeout(reveil, ms));

// ------------------------------------------------------------- prérequis

try {
  await execFileP('pdftotext', ['-v']);
} catch {
  console.error('pdftotext est introuvable — il vient de poppler.');
  console.error('  macOS  : brew install poppler');
  console.error('  Debian : apt install poppler-utils');
  process.exit(1);
}

await mkdir(CACHE, { recursive: true });

const pool = createPool({ statement_timeout: 0 });
if (!SEC && !REPARER) await pool.query(await readFile(path.join(ROOT, 'sql', 'sections.sql'), 'utf8'));

// ------------------------------------------------------------- documents

// Un cache local antérieur à la dernière vérification ne doit jamais
// écraser la version publiée, même lors d'une reconstruction complète.
const verifies = new Map();
const { rows: [schema] } = await pool.query("SELECT to_regclass('docs.suivi_documents') AS suivi");
if (schema.suivi) {
  const { rows } = await pool.query(`SELECT code_cis, source_hash FROM docs.document_parse
    JOIN docs.suivi_documents USING(code_cis)
    WHERE document_type='rcp' AND source='bdpm_pdf' AND empreintes->>'rcp'=source_hash`);
  for (const row of rows) verifies.set(row.code_cis, row.source_hash);
}

const connu = new Map();
if (!TOUT) {
  const { rows } = await pool.query(
    `SELECT code_cis, source_hash, parser_version
     FROM docs.document_parse WHERE source = 'bdpm_pdf' AND document_type = 'rcp'`,
  );
  for (const row of rows) connu.set(row.code_cis, `${row.source_hash}|${row.parser_version}`);
}

// La dénomination choisit la forme dans un PDF qui les décrit toutes (posologies différentes).
// Jointure stricte : une spécialité retirée de la BDPM n'est plus ni téléchargée
// ni découpée (cis_documents garde son document) ; build-sections purge ses rubriques.
const { rows: cibles } = await pool.query(
  `SELECT d.code_cis, s.denomination_medicament AS denomination
   FROM dbpm.cis_documents d
   JOIN dbpm.cis_bdpm s USING (code_cis)
   WHERE d.document_type = 'rcp_notice'
     AND coalesce(d.html_content, '') = ''
     AND ($1::text[] IS NULL OR d.code_cis = ANY($1))
   ORDER BY d.code_cis
   ${LIMITE ? `LIMIT ${LIMITE}` : ''}`,
  [CIS.length > 0 ? CIS : null],
);

console.log(`${cibles.length.toLocaleString('fr-FR')} spécialité(s) sans HTML`);
console.log(`découpeur PDF v${VERSION_PDF}${SEC ? ' — à blanc' : ''}\n`);
if (REPARER && cibles.length !== new Set(CIS).size) throw new Error('CIS absent ou sans PDF');

const bilan = {
  sautes: 0, traites: 0, ok: 0, partiel: 0, echec: 0, retires: 0,
  rubriques: 0, pages: 0, telecharges: 0, mutualises: 0, freine: 0, html: 0,
};

// Le texte officiel l'emporte : un RCP ou une notice que la BDPM publie en HTML
// n'est jamais reconstruit du PDF (sinon les deux découpeurs le réécrivent tour à tour).
const { rows: publiesEnHtml } = await pool.query(
  `SELECT code_cis || '|' || document_type AS cle FROM dbpm.cis_documents
   WHERE document_type IN ('rcp', 'notice') AND coalesce(html_content, '') <> ''`,
);
const enHtml = new Set(publiesEnHtml.map((ligne) => ligne.cle));
const soucis = [];

// -------------------------------------------------- résolution du lien réel

/** Fiche document de la BDPM, qui porte le lien du PDF (visée directe, sans la 301 de affichageDoc.php). */
const fiche = (cis) =>
  `${config.documentBaseUrl}/medicament/${encodeURIComponent(cis)}/extrait`;

const PDF_DANS_PAGE = /https?:\/\/[^\s"'<>]+?\.pdf/gi;

/** cis -> URL du PDF, persisté. */
let liens = {};
try {
  liens = JSON.parse(await readFile(LIENS, 'utf8'));
} catch {
  /* premier passage */
}
let liensModifies = 0;

const enregistrerLiens = async () => {
  if (liensModifies === 0) return;
  await writeFile(LIENS, JSON.stringify(liens, null, 1));
  liensModifies = 0;
};

async function resoudreLien(cis) {
  if (liens[cis] && !RENOUVELER) return liens[cis];

  const reponse = await fetch(fiche(cis), { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(30000) });
  await dormir(PAUSE);

  // 404 : CIS disparu de la BDPM, traité comme une fiche sans lien et mémorisé.
  if (reponse.status === 404) {
    liens[cis] = null;
    liensModifies += 1;
    return null;
  }
  if (!reponse.ok) throw new Error(`fiche BDPM HTTP ${reponse.status}`);

  const page = await reponse.text();
  bilan.pages += 1;

  // Le premier PDF d'un domaine autorisé est le bon. Son absence est normale pour une AMM retirée.
  const url = [...page.matchAll(PDF_DANS_PAGE)].map((lien) => safeDocumentUrl(lien[0])).find(Boolean) ?? repliEma(cis, page);

  liens[cis] = url ?? null;
  liensModifies += 1;
  if (liensModifies >= 25) await enregistrerLiens();
  return liens[cis];
}

// --------------------------------------------------------- téléchargement

/**
 * Nom local haché sur l'URL entière : l'EMA réutilise un même nom de fichier dans
 * des répertoires différents pour des médicaments différents.
 */
const nomLocal = (url) => {
  const base = path
    .basename(new URL(url).pathname, '.pdf')
    .replace(/[^\w.-]/g, '_')
    .slice(0, 80);
  return path.join(CACHE, `${base}-${createHash('sha1').update(url).digest('hex').slice(0, 12)}.pdf`);
};

/** URL abandonnées pendant cette exécution. */
const perdues = new Map();
const telecharges = new Set();

async function recupererPdf(url) {
  const fichier = nomLocal(url);
  if (!RENOUVELER || telecharges.has(url)) {
    try {
      return { buffer: await readFile(fichier), fichier };
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  // Un PDF sert plusieurs CIS : un refus ne se paie qu'une fois.
  if (perdues.has(url)) throw new Error(perdues.get(url));

  for (let essai = 1; essai <= TENTATIVES; essai += 1) {
    const reponse = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(90000) });

    // Débit limité : respecter Retry-After et ralentir pour le reste de l'exécution.
    if (reponse.status === 429 || reponse.status === 503) {
      bilan.freine += 1;
      pausePdf = Math.min(pausePdf + 1000, PAUSE_PDF_MAX);
      const entete = Number.parseInt(reponse.headers.get('retry-after') ?? '', 10);
      await dormir(Number.isFinite(entete) ? entete * 1000 : essai * 8000);
      continue;
    }

    if (!reponse.ok) {
      const motif = `PDF HTTP ${reponse.status}`;
      perdues.set(url, motif);
      throw new Error(motif);
    }

    const buffer = Buffer.from(await reponse.arrayBuffer());
    if (buffer.subarray(0, 4).toString() !== '%PDF') {
      const motif = 'la réponse n’est pas un PDF';
      perdues.set(url, motif);
      throw new Error(motif);
    }

    await writeFile(fichier, buffer);
    telecharges.add(url);
    await dormir(pausePdf);
    bilan.telecharges += 1;
    return { buffer, fichier };
  }

  const motif = `refus répété de l’EMA après ${TENTATIVES} tentatives`;
  perdues.set(url, motif);
  throw new Error(motif);
}

async function extraireTexte(fichier) {
  const sortie = `${fichier}.txt`;
  // Les filigranes diagonaux coupent les titres et les phrases en fragments.
  await execFileP('pdftotext', ['-layout', '-nodiag', '-enc', 'UTF-8', fichier, sortie]);
  const texte = await readFile(sortie, 'utf8');
  await unlink(sortie).catch(() => {});
  return texte;
}

// ------------------------------------------------------------- traitement

/** Un PDF sert plusieurs CIS : découpé une seule fois. */
const dejaDecoupe = new Map();

let abandonsSuite = 0;
let arreteTot = false;
let rang = 0;
for (const cible of cibles) {
  rang += 1;
  process.stdout.write(`\r  ${rang} / ${cibles.length}…`);

  let url;
  try {
    url = REPARER ? liens[cible.code_cis] : await resoudreLien(cible.code_cis);
    if (REPARER && !url) throw new Error('Lien absent du cache');
  } catch (err) {
    soucis.push({ cis: cible.code_cis, motif: err.message });
    bilan.echec += 1;
    continue;
  }

  // Hors périmètre BDPM : pas un échec de découpage.
  if (!url) {
    bilan.retires += 1;
    continue;
  }

  let pdf;
  try {
    if (REPARER) {
      const fichier = nomLocal(url);
      pdf = { fichier, buffer: await readFile(fichier) };
      if (!connu.get(cible.code_cis)?.startsWith(empreinte(pdf.buffer) + '|')) throw new Error('PDF différent de la source en base');
    } else pdf = await recupererPdf(url);
    abandonsSuite = 0;
  } catch (err) {
    soucis.push({ cis: cible.code_cis, motif: `téléchargement : ${err.message}` });
    if (MANQUANTS && err.message === 'PDF HTTP 404') {
      console.warn('PDF non disponible, nouvelle tentative au prochain passage', cible.code_cis);
      continue;
    }
    bilan.echec += 1;
    abandonsSuite += 1;
    // L'EMA refuse tout : arrêt propre, le travail fait est déjà en base.
    if (abandonsSuite >= ABANDONS_AVANT_ARRET) {
      arreteTot = true;
      break;
    }
    continue;
  }

  const hash = empreinte(pdf.buffer);
  if (verifies.has(cible.code_cis) && verifies.get(cible.code_cis) !== hash) {
    console.warn('PDF différent de la version vérifiée, passer par npm run renouveler', cible.code_cis);
    bilan.sautes += 1;
    continue;
  }
  if (connu.get(cible.code_cis) === `${hash}|${VERSION_PDF}`) {
    bilan.sautes += 1;
    continue;
  }

  // Le découpage dépend aussi de la forme : deux CIS d'une spécialité diffèrent.
  const cle = `${hash}|${cible.denomination ?? ''}`;

  let resultats = dejaDecoupe.get(cle);
  if (resultats) {
    bilan.mutualises += 1;
  } else {
    try {
      const documents = pdfEnDocuments(await extraireTexte(pdf.fichier), {
        denomination: cible.denomination,
      });
      // Pas de complétion du balisage mixte : pdftotext mêle les colonnes, un
      // paragraphe porte souvent le numéro voisin (« 5 6. Comment conserver… »).
      resultats = documents.filter(doc => !REPARER || doc.type === 'rcp')
        .map((doc) => ({ type: doc.type, ...splitDocument(doc.html, doc.type, { completer: false }) }));
    } catch (err) {
      soucis.push({ cis: cible.code_cis, motif: `extraction : ${err.message}` });
      bilan.echec += 1;
      continue;
    }
    dejaDecoupe.set(cle, resultats);
  }

  bilan.traites += 1;

  const rcp = resultats.find((resultat) => resultat.type === 'rcp');
  const { erreurs, atypiques } = verifierRcpPdf(rcp?.sections ?? [], hash);
  if (!REPARER && titreAmgevita(cible.denomination) && !resultats.some(doc => doc.type === 'notice' && doc.statut === 'ok')) {
    erreurs.push('notice AMGEVITA incomplète');
  }
  if (erreurs.length || (REPARER && (atypiques.length || rcp.statut !== 'ok'))) {
    bilan.echec += 1;
    soucis.push({ cis: cible.code_cis, motif: 'RCP non écrit : ' + [...erreurs, ...atypiques, ...(rcp?.manquantes ?? [])].join(', ') });
    continue;
  }
  const statut = rcp?.statut ?? 'echec';
  bilan[statut] += 1;
  bilan.rubriques += resultats.reduce((somme, resultat) => somme + resultat.sections.length, 0);

  if (statut !== 'ok') {
    soucis.push({
      cis: cible.code_cis,
      motif: `RCP ${statut}${rcp?.manquantes.length ? ` — manque ${rcp.manquantes.join(', ')}` : ''}`,
    });
  }

  if (SEC || statut === 'echec') continue;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (REPARER) {
      const source = await client.query(`SELECT 1 FROM docs.document_parse
        WHERE code_cis=$1 AND document_type='rcp' AND source='bdpm_pdf' AND source_hash=$2 FOR UPDATE`,
      [cible.code_cis, hash]);
      if (!source.rowCount || enHtml.has(cible.code_cis + '|rcp')) throw new Error('Source modifiée');
    }

    for (const resultat of resultats) {
      if (resultat.statut === 'echec') continue;
      if (enHtml.has(`${cible.code_cis}|${resultat.type}`)) {
        bilan.html += 1;
        continue;
      }
      if (MANQUANTS) {
        const present = await client.query(`SELECT 1 FROM docs.document_parse WHERE code_cis=$1 AND document_type=$2
          UNION ALL SELECT 1 FROM docs.rcp_sections WHERE code_cis=$1 AND document_type=$2 LIMIT 1`,
        [cible.code_cis, resultat.type]);
        if (present.rowCount) continue;
      } else await client.query(
        'DELETE FROM docs.rcp_sections WHERE code_cis = $1 AND document_type = $2',
        [cible.code_cis, resultat.type],
      );

      for (const section of resultat.sections) {
        await client.query(
          `INSERT INTO docs.rcp_sections
             (code_cis, document_type, position, numero, libelle, profondeur, canonical, html, texte, source)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'bdpm_pdf')`,
          [
            cible.code_cis, resultat.type, section.position, section.numero,
            section.libelle, section.profondeur, section.canonical, section.html, section.texte,
          ],
        );
      }

      await client.query(
        `INSERT INTO docs.document_parse
           (code_cis, document_type, source_hash, parser_version, section_count, statut, manquantes, source, parsed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'bdpm_pdf', now())
         ON CONFLICT (code_cis, document_type) DO UPDATE SET
           source_hash = excluded.source_hash,
           parser_version = excluded.parser_version,
           section_count = excluded.section_count,
           statut = excluded.statut,
           manquantes = excluded.manquantes,
           source = excluded.source,
           parsed_at = now()`,
        [cible.code_cis, resultat.type, hash, VERSION_PDF, resultat.sections.length, resultat.statut, resultat.manquantes],
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    process.exitCode = 1;
    soucis.push({ cis: cible.code_cis, motif: `écriture : ${err.message}` });
  } finally {
    client.release();
  }
}

await enregistrerLiens();

// ------------------------------------------------------------------ bilan

if (arreteTot) {
  console.log(
    `\n\n  Arrêt : ${ABANDONS_AVANT_ARRET} refus consécutifs de l'EMA.` +
      '\n  Relancer plus tard reprend où on en est — rien n\'est perdu.',
  );
}

const pct = (nombre) => (bilan.traites === 0 ? '—' : `${Math.round((nombre / bilan.traites) * 100)} %`);
const nb = (nombre) => nombre.toLocaleString('fr-FR');

console.log(`\n\n${'─'.repeat(52)}`);
console.log(`  fiches BDPM lues        ${nb(bilan.pages)}`);
console.log(`  hors périmètre BDPM     ${nb(bilan.retires)}`);
console.log(`  PDF téléchargés         ${nb(bilan.telecharges)}${bilan.freine ? `  (${nb(bilan.freine)} refus de débit, pause portée à ${pausePdf} ms)` : ''}`);
console.log(`  sautés (inchangés)      ${nb(bilan.sautes)}`);
console.log(`  traités                 ${nb(bilan.traites)}  dont ${nb(bilan.mutualises)} sur un PDF déjà découpé`);
console.log('');
console.log(`  RCP complet             ${nb(bilan.ok)}  (${pct(bilan.ok)})`);
console.log(`  RCP partiel             ${nb(bilan.partiel)}  (${pct(bilan.partiel)})`);
console.log(`  échec                   ${nb(bilan.echec)}`);
console.log('');
console.log(`  rubriques découpées     ${nb(bilan.rubriques)}`);
if (bilan.html > 0) console.log(`  laissés au HTML BDPM    ${nb(bilan.html)} document(s), publiés en HTML`);

if (soucis.length > 0) {
  console.log(`\n  ${soucis.length} document(s) à regarder (20 premiers) :`);
  for (const souci of soucis.slice(0, 20)) console.log(`    ${souci.cis}  ${souci.motif}`);
}

console.log(`\n  Cache dans ${path.relative(ROOT, CACHE)} — supprimable sans risque.\n`);
await pool.end();
if (bilan.echec) process.exitCode = 1;
