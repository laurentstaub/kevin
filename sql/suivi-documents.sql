-- Une ligne par spécialité. Les dates ne s'appliquent qu'aux empreintes contrôlées.
CREATE TABLE IF NOT EXISTS docs.suivi_documents (
  code_cis text PRIMARY KEY,
  tentative timestamptz NOT NULL DEFAULT now(),
  erreur text,
  verifie_le timestamptz,
  empreintes jsonb,
  revisions jsonb
);

-- Dernière version remplacée, dans la même transaction que le nouvel index.
CREATE TABLE IF NOT EXISTS docs.repli_documents (
  code_cis text PRIMARY KEY,
  sauvegarde_le timestamptz NOT NULL DEFAULT now(),
  remplace_par jsonb NOT NULL,
  bruts jsonb NOT NULL,
  analyses jsonb NOT NULL,
  rubriques jsonb NOT NULL,
  suivi jsonb
);

CREATE INDEX IF NOT EXISTS idx_derniere_analyse ON docs.document_parse(parsed_at);
