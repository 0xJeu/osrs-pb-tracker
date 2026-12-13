import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function functionFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('_')) return [];
    if (!entry.isDirectory()) return [entry.name];
    return functionFiles(join(directory, entry.name)).map((file) => join(entry.name, file));
  });
}

it('keeps api/index.ts as the only Vercel function', () => {
  expect(
    functionFiles('api'),
    'Vercel counts every file in api/ that does not start with _ as a Serverless Function. ' +
      'The Hobby plan allows 12 per deployment. exceeded_serverless_functions_per_deployment blocked PR #73. ' +
      'The backend uses one function, api/index.ts, and vercel.json rewrites every /api/* path to it. ' +
      'New routes belong in src/app.ts. Shared helpers in api/ must start with _.',
  ).toEqual(['index.ts']);
});

it('rewrites nested API paths to the single function', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
  expect(
    config.rewrites,
    'Removing the API rewrite brings back Vercel platform 404s on nested paths such as /api/search/all.',
  ).toEqual(expect.arrayContaining([{ source: '/api/(.*)', destination: '/api' }]));
});
