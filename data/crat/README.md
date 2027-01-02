# Liens CRAT

Le fichier `liens.json` associe des codes substance BDPM aux pages publiques
« Grossesse » et « Allaitement » du [CRAT, Centre de référence sur les agents
tératogènes](https://www.lecrat.fr/). Catalogue consulté le 1er janvier 2027.

Les [mentions légales du CRAT](https://www.lecrat.fr/mentions-legales/)
encadrent les renvois. L’indexeur ne demande que les titres et les URL.
Les liens ouvrent un nouvel onglet sans transmettre la page d’origine.
Aucun texte clinique du CRAT n’est stocké, analysé ou affiché par Médipile.
L’absence de lien ne donne aucune indication sur le risque.

## Mise à jour manuelle

Avec la base locale configurée, exécuter `node scripts/indexer-crat.js`.
Pour réutiliser un export JSON du catalogue public (tableau de `{title,url}`),
passer son chemin en argument. Examiner le diff et lancer les tests avant publication.

- Le rapprochement utilise les dénominations entières des substances actives et
  fractions thérapeutiques, quelques sels et les équivalences explicites de
  `src/index-crat.js`. Les codes conservent leurs zéros initiaux.
- Les titres de classes et les intitulés ambigus sont écartés. Le lévonorgestrel
  a deux URL par thème sous le même titre dans cette édition.
- Pour l’ulipristal, vérifier les deux pages [Grossesse](https://www.lecrat.fr/6271/)
  et [Allaitement](https://www.lecrat.fr/6272/). Le périmètre retenu dans
  `src/crat.js` est la présentation orale à 30 mg.
- Les associations affichent chaque substance identifiée. Pour une recherche
  ciblée, seuls les renvois communs aux spécialités retenues sont proposés.
