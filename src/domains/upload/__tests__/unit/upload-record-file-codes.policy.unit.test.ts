import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { RECORD_FILE_WRITER_CODES } from '@/domains/upload/upload.permissions.js';

const SUB_DOMAINS = join(process.cwd(), 'src/domains/app/sub-domains');

/** The record tables whose bodies take uploaded files, by their folder. */
function recordsThatTakeFiles(): { folder: string; path: string }[] {
  return readdirSync(SUB_DOMAINS, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.dto.ts') && !path.includes('__tests__'))
    .filter((path) =>
      /^\s+(file_keys?|attachment_keys):/m.test(readFileSync(join(SUB_DOMAINS, path), 'utf8')),
    )
    .map((path) => ({ folder: path.split('/').at(-2) ?? '', path: path.replace('.dto.ts', '') }));
}

/** Each POST and PATCH of a routes file with the codes its preHandlers ask for. */
function writeCodesOf(routesFile: string): string[][] {
  return routesFile
    .split(/zodApplication\.(?=(?:get|post|patch|put|delete)\b)/)
    .filter((block) => /^(post|patch)\b/.test(block))
    .map((block) =>
      [...block.matchAll(/requireOrganizationPermission\(APP_PERMISSIONS\.(\w+)\)/g)].map(
        ([, name]) => APP_PERMISSIONS[name as keyof typeof APP_PERMISSIONS],
      ),
    );
}

describe('RECORD_FILE_WRITER_CODES mirrors the routes that add a file to a record', () => {
  it('finds every record that takes files', () => {
    expect(
      recordsThatTakeFiles()
        .map((record) => record.folder)
        .sort(),
    ).toEqual([
      'contact-activities',
      'patient-images',
      'patient-reports',
      'patient-reviews',
      'payments',
    ]);
  });

  it('every entry is what one of those routes asks for', () => {
    const asked = recordsThatTakeFiles().flatMap((record) =>
      writeCodesOf(readFileSync(join(SUB_DOMAINS, `${record.path}.routes.ts`), 'utf8')),
    );
    for (const codes of RECORD_FILE_WRITER_CODES) {
      expect(asked.map((entry) => [...entry].sort().join())).toContain([...codes].sort().join());
    }
  });

  it('every record that takes files has an entry its writers hold', () => {
    for (const record of recordsThatTakeFiles()) {
      const asked = writeCodesOf(
        readFileSync(join(SUB_DOMAINS, `${record.path}.routes.ts`), 'utf8'),
      );
      const covered = asked.some((codes) =>
        RECORD_FILE_WRITER_CODES.some((entry) => entry.every((code) => codes.includes(code))),
      );
      expect(covered, record.folder).toBe(true);
    }
  });
});
