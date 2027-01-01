# Contrôle des RCP du 31 décembre 2026

Le contrôle local porte sur les spécialités commercialisées. Les 13 absences
examinées concernent uniquement les procédures nationales et centralisées.
`npm run check-donnees` recalcule la liste à partir de la base.

## Rubriques 4.5

Les 22 titres vides ont 42 sous-rubriques renseignées, 22 en 4.5.1 et 20 en
4.5.2. Les recherches lisent ces textes sans les dupliquer dans le parent.
Une spécialité compte une seule fois. Sur [Xenetix 250](https://base-donnees-publique.medicaments.gouv.fr/medicament/60407463/extrait),
vérifier que « metformine » mène à 4.5.1 et « bilirubine » à 4.5.2.

## RCP et notices récupérés

Le [PDF français d’Amgevita](https://www.ema.europa.eu/fr/documents/product-information/amgevita-epar-product-information_fr.pdf)
contient plusieurs concentrations. Quand la fiche BDPM présente un lien vide,
le recours direct à ce PDF est limité à trois CIS dont le nom est vérifié.
La composition doit confirmer le dosage et le volume dans les deux documents.

CIS | Présentation
--- | ---
67088865 | 80 mg en seringue de 0,8 mL
67755508 | 40 mg en stylo de 0,4 mL
69065452 | 80 mg en stylo de 0,8 mL

## Dix RCP français encore indisponibles

Les neuf premières fiches BDPM ne fournissaient ni texte ni lien exploitable.
Pour Xbonzy, le lien français renvoyait HTTP 404. La [fiche EMA](https://www.ema.europa.eu/en/medicines/human/EPAR/xbonzy)
ne proposait que le document anglais. Une absence de document ne permet pas
de conclure à l’absence d’interaction.

- [61009850 · SELGINE, pâte dentifrice](https://base-donnees-publique.medicaments.gouv.fr/medicament/61009850/extrait)
- [61318416 · ALCOOL A USAGE MEDICAL GILBERT, solution pour application locale](https://base-donnees-publique.medicaments.gouv.fr/medicament/61318416/extrait)
- [61448203 · GELUTROPHYL 200 mg, gélule](https://base-donnees-publique.medicaments.gouv.fr/medicament/61448203/extrait)
- [61786112 · BRONCHODERMINE, pommade](https://base-donnees-publique.medicaments.gouv.fr/medicament/61786112/extrait)
- [63599951 · OTYLOL, solution pour instillation auriculaire](https://base-donnees-publique.medicaments.gouv.fr/medicament/63599951/extrait)
- [66383389 · NEUROSTHENOL, solution buvable](https://base-donnees-publique.medicaments.gouv.fr/medicament/66383389/extrait)
- [66882901 · SEDACOLLYRE CETYLPYRIDINIUM 0,25 POUR MILLE, collyre en récipient unidose](https://base-donnees-publique.medicaments.gouv.fr/medicament/66882901/extrait)
- [67261790 · EOSINE AQUEUSE NEITUM 2 POUR CENT, solution pour application cutanée en récipient unidose](https://base-donnees-publique.medicaments.gouv.fr/medicament/67261790/extrait)
- [68513504 · LARGACTIL 4 POUR CENT, solution buvable en gouttes](https://base-donnees-publique.medicaments.gouv.fr/medicament/68513504/extrait)
- [69177113 · XBONZY 120 mg, solution injectable](https://base-donnees-publique.medicaments.gouv.fr/medicament/69177113/extrait)

## Six titres de PDF

- [Valdoxan, p. 13](https://www.ema.europa.eu/fr/documents/product-information/valdoxan-epar-product-information_fr.pdf#page=13) · CIS 67218369. Le titre 5.2 est collé à la fin d’un paragraphe. Le découpage conserve ce paragraphe et rétablit le libellé « Propriétés pharmacocinétiques ».
- [Ifirmasta, p. 7](https://www.ema.europa.eu/fr/documents/product-information/ifirmasta-epar-product-information_fr.pdf#page=7) · CIS 60488216, 60582498, 66542998. « Effets indisérables » figure bien en 4.8.
- [Odomzo, p. 18](https://www.ema.europa.eu/fr/documents/product-information/odomzo-epar-product-information_fr.pdf#page=18) et [Waylivra, p. 16](https://www.ema.europa.eu/fr/documents/product-information/waylivra-epar-product-information_fr.pdf#page=16) · CIS 65006905 et 65766872. Le titre 5.2 reprend « Propriétés pharmacodynamiques ».

Ces cinq derniers titres restent tels que publiés. Le contrôle les distingue
des anomalies à examiner uniquement si l’empreinte du PDF, le numéro de
rubrique et le libellé correspondent à la vérification.
