// Regenerate content/ontology.ttl from content/skeleton.json (forced).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOntologyFile } from '../lib/rdf.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const res = await buildOntologyFile(root, { force: true });
console.log('ontology.ttl を生成しました:', res.ontoPath);
