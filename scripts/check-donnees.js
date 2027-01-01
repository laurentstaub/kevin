/**
 * Contrôle la fraîcheur des données ; sort en erreur si un contrôle est en rupture.
 * À enchaîner après chaque chargement.
 *   npm run check-donnees
 *   npm run check-donnees -- --tolerant   n'échoue pas, se contente de dire
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../src/config.js';
import { createPool } from '../src/db.js';
import { falaise, plancher, age } from '../src/controles.js';
import { compterOrphelins } from '../src/orphelins.js';
import { auditerRcpPdf } from '../src/controle-pdf.js';

const TOLERANT = process.argv.includes('--tolerant');
const MAINTENANT = new Date();
const pool = createPool({ statement_timeout: 0 });

const pct = (part) => (part === null ? '—' : `${(part * 100).toFixed(1)} %`);
const verdicts = [];

/** Un état inconnu (ex. « pas de norme » de `falaise`) donne « indéterminable », jamais « rupture ». */
const verdict = (etat) => (['ok', 'alerte', 'rupture'].includes(etat) ? etat : 'indeterminable');

const dire = (etat, titre, detail) => {
  const marque = {
    ok: '  ok   ',
    alerte: '  alerte',
    rupture: '  RUPTURE',
    indeterminable: '  ?    ',
  }[etat] ?? '  ?    ';
  console.log(`${marque}  ${titre}`);
  if (detail) console.log(`          ${detail}`);
  verdicts.push({ etat, titre });
};

/** Cohortes d'AMM : les entrées récentes sont-elles traitées comme le reste ? */
async function cohortes(condition) {
  const { rows } = await pool.query(
    `SELECT extract(year FROM m.date_amm)::int AS periode,
            count(*) FILTER (WHERE ${condition})::int     AS avec,
            count(*) FILTER (WHERE NOT (${condition}))::int AS sans
     FROM dbpm.cis_bdpm m
     WHERE m.date_amm IS NOT NULL
       AND EXISTS (SELECT 1 FROM dbpm.cis_cip_bdpm p
                   WHERE p.code_cis = m.code_cis
                     AND p.etat_commercialisation ILIKE 'Déclaration de commercialisation%')
       AND coalesce(m.type_procedure_amm, '') !~* 'importation\\s+parall|hom[ée]o|phyto'
     GROUP BY 1`,
  );
  return rows;
}

try {
  console.log('\nFraîcheur des données\n');

  // ---- 1. La collecte des documents tourne-t-elle encore ? ----------------
  const docs = falaise(await cohortes(
    `EXISTS (SELECT 1 FROM dbpm.cis_documents d WHERE d.code_cis = m.code_cis)`,
  ));
  dire(
    verdict(docs.etat),
    `Collecte des documents — norme ${pct(docs.reference)}`,
    docs.ruptures.length > 0
      ? `effondrement sur ${docs.ruptures.map((rupture) => `${rupture.periode} (${pct(rupture.couverture)})`).join(', ')}`
        + ` — dernière année conforme : ${docs.derniereSaine ?? 'aucune'}`
      : docs.alertes.length > 0
        ? `en retrait sur ${docs.alertes.map((alerte) => `${alerte.periode} (${pct(alerte.couverture)})`).join(', ')}`
        : null,
  );

  // ---- 2. La classification ATC suit-elle ? ------------------------------
  // Source annuelle : les AMM de l'année manquent légitimement. Alerte, rupture seulement si effondrement.
  const atc = falaise(
    await cohortes(`EXISTS (SELECT 1 FROM ref.cis_atc_mapping a WHERE a.code_cis = m.code_cis)`),
    { seuilRupture: 0.25, seuilAlerte: 0.7 },
  );
  dire(
    verdict(atc.etat),
    `Classification ATC — norme ${pct(atc.reference)}`,
    atc.ruptures.length > 0
      ? `effondrement sur ${atc.ruptures.map((rupture) => `${rupture.periode} (${pct(rupture.couverture)})`).join(', ')}`
      : atc.alertes.length > 0
        ? `en retrait sur ${atc.alertes.map((alerte) => `${alerte.periode} (${pct(alerte.couverture)})`).join(', ')}`
        : null,
  );

  // ---- 3. Ce qui a été collecté a-t-il été découpé ? ---------------------
  const { rows: [decoupe] } = await pool.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM docs.rcp_sections r
                                           WHERE r.code_cis = d.code_cis))::int AS ok
     FROM (SELECT DISTINCT code_cis FROM dbpm.cis_documents
           WHERE (coalesce(html_content, '') <> '' OR coalesce(file_path, '') <> '')
             -- Spécialité retirée de la BDPM : document gardé, plus découpé (build-sections).
             AND EXISTS (SELECT 1 FROM dbpm.cis_bdpm m WHERE m.code_cis = cis_documents.code_cis)) d`,
  );
  const verdictDecoupe = plancher(decoupe, { minimum: 0.95, libelle: 'Découpage des documents collectés' });
  dire(verdictDecoupe.etat, `${verdictDecoupe.libelle} — ${pct(verdictDecoupe.part)}`,
    verdictDecoupe.etat === 'rupture' ? `attendu au moins ${pct(verdictDecoupe.minimum)} — relancer build-sections` : null);

  // Rubriques de spécialités retirées de la BDPM : build-sections les purge.
  {
    const { orphelins, rubriques } = await compterOrphelins(pool);
    dire(orphelins === 0 ? 'ok' : 'alerte',
      `Rubriques orphelines — ${orphelins.toLocaleString('fr-FR')} spécialité${orphelins > 1 ? 's' : ''} retirée${orphelins > 1 ? 's' : ''} de la BDPM`,
      orphelins > 0 ? `${rubriques.toLocaleString('fr-FR')} rubriques encore cherchables : relancer build-sections` : null);
  }

  // Le taux de découpage ignore les spécialités sans document collecté.
  // Compter les manques sans assimiler toute absence à un défaut de collecte.
  const { rows: [couverture] } = await pool.query(
    `WITH rcp AS (
       SELECT code_cis, bool_or((numero = '4.5' OR numero LIKE '4.5.%') AND texte ~ '[[:alnum:]]') AS interactions,
              bool_or(numero = '6.1' AND texte ~ '[[:alnum:]]') AS excipients
       FROM docs.rcp_sections WHERE document_type = 'rcp' GROUP BY code_cis
     )
     SELECT count(*)::int AS total, count(rcp.code_cis)::int AS documents,
            array_agg(m.code_cis ORDER BY m.code_cis) FILTER (WHERE rcp.code_cis IS NULL
              AND m.type_procedure_amm IN ('Procédure nationale','Procédure centralisée')) AS absents,
            count(*) FILTER (WHERE interactions)::int AS interactions,
            count(*) FILTER (WHERE excipients)::int AS excipients
     FROM dbpm.cis_bdpm m LEFT JOIN rcp USING (code_cis)
     WHERE m.etat_commercialisation = 'Commercialisée'`,
  );
  console.log(`         Sur ${couverture.total} spécialités commercialisées, `
    + `${couverture.total - couverture.documents} sans RCP découpé, `
    + `sur les ${couverture.documents} RCP découpés, ${couverture.documents - couverture.interactions} sans 4.5 `
    + `et ${couverture.documents - couverture.excipients} sans 6.1 lisibles`);
  if (couverture.absents) dire('alerte',
    `${couverture.absents.length} spécialités commercialisées en procédure nationale ou centralisée sans RCP découpé`,
    couverture.absents.join(', '));

  const pdf = await auditerRcpPdf(pool);
  dire(pdf.erreurs.length || !pdf.total ? 'rupture' : 'ok',
    `RCP PDF — ${pdf.erreurs.length} incomplets ou incohérents sur ${pdf.total}`,
    pdf.erreurs.join('\n          '));
  if (pdf.confirmes.length) console.log(`         ${pdf.confirmes.length} titres atypiques conformes aux PDF vérifiés`);
  if (pdf.atypiques.length) dire('alerte', 'Titres PDF à comparer à la source', pdf.atypiques.join('\n          '));
  if (pdf.sansTexte.length) dire('alerte', 'PDF sans RCP extrait, spécialités non commercialisées', pdf.sansTexte.join(', '));

  const { rows: [schema] } = await pool.query("SELECT to_regclass('docs.suivi_documents') AS suivi");
  if (!schema.suivi) dire('alerte', 'Suivi RCP et notices absent');
  else {
    const { rows } = await pool.query(`
      WITH etat AS (
        SELECT p.source, s.erreur,
          CASE WHEN s.empreintes->>'rcp'=p.source_hash AND s.empreintes->>'notice'=n.source_hash
            THEN s.verifie_le END AS date
        FROM docs.document_parse p JOIN dbpm.cis_bdpm m USING(code_cis)
        LEFT JOIN docs.document_parse n ON n.code_cis=p.code_cis AND n.document_type='notice'
        LEFT JOIN docs.suivi_documents s ON s.code_cis=p.code_cis
        WHERE p.document_type='rcp' AND m.etat_commercialisation='Commercialisée'
      )
      SELECT source, count(*)::int AS total, count(erreur)::int AS echecs,
        count(*) FILTER (WHERE date IS NULL)::int AS inconnus,
        count(*) FILTER (WHERE date < now()-interval '90 days')::int AS anciens
      FROM etat GROUP BY source`);
    for (const { source, total, echecs, anciens, inconnus } of rows) {
      dire(echecs || anciens || inconnus ? 'alerte' : 'ok',
        `${source} — ${total - inconnus - anciens}/${total} paires vérifiées depuis 90 jours`,
        `${inconnus} sans contrôle de cette version, ${anciens} plus anciennes, ${echecs} derniers essais en échec`);
    }
  }

  // ---- 4. Depuis quand rien n'a été écrit ? ------------------------------
  // Seule la date de dernière écriture n'est pas masquée par une moyenne.
  const { rows: [dates] } = await pool.query(
    `SELECT (SELECT max(last_updated) FROM dbpm.cis_documents)  AS collecte,
            (SELECT max(parsed_at)    FROM docs.document_parse) AS decoupage,
            (SELECT max(date_amm)     FROM dbpm.cis_bdpm)       AS amm,
            (SELECT max(date_debut_securite) FROM dbpm.cis_infos_importantes) AS securite`,
  );

  // Pas de contrôle sur l'AMM la plus récente : elle vieillit d'elle-même, rechargement ou non.
  // La fraîcheur du chargement se vérifie dans incident_scraper (`npm run check-bdpm`).
  for (const [cle, libelle, alerte, rupture] of [
    ['collecte', 'Dernière collecte de document', 90, 365],
    ['decoupage', 'Dernier découpage', 90, 365],
    ['securite', 'Début de la dernière information ANSM', 90, 365],
  ]) {
    const jours = age(dates[cle], MAINTENANT);
    const etat = jours === null ? 'indeterminable'
      : jours >= rupture ? 'rupture' : jours >= alerte ? 'alerte' : 'ok';
    dire(etat, `${libelle} — ${jours === null ? 'date absente' : `il y a ${jours} jours`}`,
      etat === 'rupture' ? `au-delà de ${rupture} jours, vérifier la source et son chargement` : null);
  }

  // Listes relevées à la main, sans source rechargeable : alerte si non vérifiées
  // ou relevées il y a 60 jours ou plus (l'ANSM les modifie souvent).
  {
    const biosimilaires = JSON.parse(readFileSync(path.join(ROOT, 'data', 'biosimilaires.json'), 'utf8'));
    for (const [libelle, bloc, date] of [
      ['Liste des biosimilaires (ANSM)', biosimilaires.source, biosimilaires.source.mise_a_jour],
      ['Biosimilaires substituables (arrêté)', biosimilaires.substitution, biosimilaires.substitution?.arrete_le],
    ]) {
      const jours = age(bloc?.extraite_le ?? date, MAINTENANT);
      const etat = !bloc?.verifiee_le || jours === null || jours >= 60 ? 'alerte' : 'ok';
      dire(etat, `${libelle} — texte du ${date ?? '?'}, relevé il y a ${jours ?? '?'} jours`,
        !bloc?.verifiee_le ? 'jamais vérifiée contre la source : dater verifiee_le dans data/biosimilaires.json'
          : jours >= 60 ? 'à relever de nouveau sur le site de l\'ANSM' : null);
    }
  }

  // Compléments aux lacunes de la BDPM (data/conditions-complementaires.json) :
  // sans effet dès qu'elle enregistre une condition pour le CIS — l'entrée est alors à retirer.
  {
    const { specialites = [] } = JSON.parse(
      readFileSync(path.join(ROOT, 'data', 'conditions-complementaires.json'), 'utf8'),
    );
    const confirmes = specialites.filter((entree) => entree.confirme_le).map((entree) => String(entree.cis));
    const { rows } = await pool.query(
      `SELECT cis,
              EXISTS (SELECT 1 FROM dbpm.cis_bdpm m WHERE m.code_cis = cis) AS existe,
              (SELECT count(*)::int FROM dbpm.cis_cpd_bdpm p WHERE p.code_cis = cis) AS conditions
       FROM unnest($1::text[]) AS cis`,
      [confirmes],
    );
    const couverts = rows.filter((ligne) => ligne.existe && ligne.conditions > 0).map((ligne) => ligne.cis);
    const disparus = rows.filter((ligne) => !ligne.existe).map((ligne) => ligne.cis);
    dire(couverts.length + disparus.length > 0 ? 'alerte' : 'ok',
      `Compléments aux conditions de la BDPM — ${confirmes.length} confirmé${confirmes.length > 1 ? 's' : ''}`,
      [
        couverts.length > 0 ? `la BDPM enregistre désormais des conditions pour ${couverts.join(', ')} : retirer l'entrée` : null,
        disparus.length > 0 ? `CIS absents de la BDPM : ${disparus.join(', ')}` : null,
      ].filter(Boolean).join(' ; ') || null);
  }

  // Indicatif, sans verdict : mesure le rythme des octrois, pas la chaîne.
  console.log(`         AMM la plus récente octroyée — ${
    dates.amm ? `${age(dates.amm, MAINTENANT)} jours` : 'date absente'
  } (indicatif ; fraîcheur du chargement : check-bdpm)`);

  const ruptures = verdicts.filter((constat) => constat.etat === 'rupture');
  const flous = verdicts.filter((constat) => constat.etat === 'indeterminable');
  console.log(`\n${verdicts.length} contrôles — ${ruptures.length} en rupture, `
    + `${verdicts.filter((constat) => constat.etat === 'alerte').length} en alerte`
    + `${flous.length > 0 ? `, ${flous.length} sans verdict` : ''}\n`);

  if (ruptures.length > 0 && !TOLERANT) process.exitCode = 1;
} finally {
  await pool.end();
}
