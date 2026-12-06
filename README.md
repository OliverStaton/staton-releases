# Staton poe trade

Outil indépendant d’estimation pour Path of Exile 1 sur Boosteroid. Survole
une fiche d’objet et appuie sur Ctrl+D pour la lire et ouvrir la recherche.

Le guide [BOOSTEROID-LIRE-MOI.txt](BOOSTEROID-LIRE-MOI.txt) décrit les raccourcis
du paquet Windows. Le fichier [LICENSE](LICENSE) contient la notice MIT du code.

## Construire le paquet portable

Sur Windows, installe les dépendances depuis les fichiers verrouillés
(`npm ci --include=dev` dans `main` et `renderer`), puis exécute
`npm run build` dans chacun de ces deux dossiers. Depuis la racine,
exécute `./cloud-native/build.ps1`, puis
`./package-boosteroid.ps1 -Destination './Staton-poe-trade-Windows'`.
Le dossier de destination doit être nouveau.
