import fs from 'node:fs';
import path from 'node:path';

export interface SuppliedDatasetPaths {
  baseDir: string;
  readme: string;
  restaurantsJson: string;
  restaurantsCsv: string;
  dishesJson: string;
  dishesCsv: string;
  intentsJson: string;
}

export interface LoadedRawDataset {
  paths: SuppliedDatasetPaths;
  readmeMarkdown: string;
  restaurantsJsonRaw: string;
  restaurantsCsvRaw: string;
  dishesJsonRaw: string;
  dishesCsvRaw: string;
  intentsJsonRaw: string;
}

export function resolveSuppliedDatasetPaths(rootDir: string = process.cwd()): SuppliedDatasetPaths {
  const candidates = [
    path.resolve(rootDir, 'public/assets/data'),
    path.resolve(rootDir, 'public/assets/dataset'),
    path.resolve(rootDir, 'public/assets/aistudio'),
  ];
  const baseDir =
    candidates.find((d) => fs.existsSync(path.join(d, 'restaurants_4b5456c2.json'))) ??
    candidates[2];

  return {
    baseDir,
    readme: path.join(baseDir, 'README_15ee2593.md'),
    restaurantsJson: path.join(baseDir, 'restaurants_4b5456c2.json'),
    restaurantsCsv: path.join(baseDir, 'restaurants_49dd90a1.csv'),
    dishesJson: path.join(baseDir, 'dishes_c83e1dea.json'),
    dishesCsv: path.join(baseDir, 'dishes_ed8fe10b.csv'),
    intentsJson: path.join(baseDir, 'intents_9135aee9.json'),
  };
}

export function loadSuppliedRawDataset(rootDir: string = process.cwd()): LoadedRawDataset {
  const paths = resolveSuppliedDatasetPaths(rootDir);
  return {
    paths,
    readmeMarkdown: fs.readFileSync(paths.readme, 'utf8'),
    restaurantsJsonRaw: fs.readFileSync(paths.restaurantsJson, 'utf8'),
    restaurantsCsvRaw: fs.readFileSync(paths.restaurantsCsv, 'utf8'),
    dishesJsonRaw: fs.readFileSync(paths.dishesJson, 'utf8'),
    dishesCsvRaw: fs.readFileSync(paths.dishesCsv, 'utf8'),
    intentsJsonRaw: fs.readFileSync(paths.intentsJson, 'utf8'),
  };
}
