import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ENGINE = join(__dirname, '../../src/engine');

describe('architecture boundaries', () => {
  it('the tournament engine imports nothing but itself (no D1, HTTP, React or runtime APIs)', () => {
    for (const file of readdirSync(ENGINE)) {
      const src = readFileSync(join(ENGINE, file), 'utf8');
      const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
      for (const spec of imports) expect(spec, `${file} imports ${spec}`).toMatch(/^\.\/[a-zA-Z]+$/);
      expect(src, file).not.toMatch(/\bfetch\(|D1Database|localStorage|document\.|window\./);
    }
  });
});
